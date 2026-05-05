/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { LatLng, SearchScenario, DistributionCell } from "../types";
import { BASE_SPEEDS, HEALTH_MODIFIERS, ROLE_MODIFIERS, TERRAIN_MODIFIERS, STAT_RADII } from "../constants";
import * as turf from "@turf/turf";

/**
 * Продвинутая модель движения LandSAR: генерирует органические, нециклические зоны поиска с использованием накопления коэффициентов сопротивления
 */
export async function generateOrganicZones(
  scenario: SearchScenario, 
  currentTime: Date,
  onProgress?: (p: number) => void
) {
  const { subjectProfile, terrainType, frictionData, lastKnownPoint, startTime, clues } = scenario;
  
  if (!lastKnownPoint) {
    return {
      polygons: { p80: [], p50: [], p20: [], edge: [] },
      metrics: { avgRadius: 0, maxRadius: 0, effectiveSpeed: 0, avgFriction: 1, poa: 0, sector: "---" }
    };
  }

  const baseSpeed = BASE_SPEEDS[subjectProfile.ageRange] || 2.5;
  const healthMod = HEALTH_MODIFIERS[subjectProfile.health] || 1.0;
  const roleMod = ROLE_MODIFIERS[subjectProfile.role] || 1.0;
  const terrainMod = TERRAIN_MODIFIERS[terrainType] || 1.0;
  
  // Комбинированная скорость
  const avgSpeed = baseSpeed * healthMod * roleMod;

  const elapsedMs = currentTime.getTime() - startTime.getTime();
  const elapsedHrs = Math.max(0.2, elapsedMs / (1000 * 60 * 60));

  // Статистические ограничения для данной категории
  const [r50, r75, r95] = STAT_RADII[subjectProfile.ageRange] || [2, 5, 10];

  // ОПРЕДЕЛЕНИЕ ИСТОЧНИКОВ
  // Для поиска одного человека актуальной является только САМАЯ СВЕЖАЯ точка (LATEST confirmed point).
  // Если мы нашли след в T+5, то бюджет времени от LKP (T+0) уже не имеет значения для текущего положения,
  // так как неопределенность "схлопнулась" в этой точке в момент T+5.
  const allPoints = [
    ...(lastKnownPoint ? [{ location: lastKnownPoint, timestamp: startTime, isLKP: true }] : []),
    ...(clues || []).map(c => ({ location: c.location, timestamp: c.timestamp, isLKP: false }))
  ].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

  // Берем только самую последнюю по времени точку как актуальный источник
  const latestSource = allPoints[0];
  if (!latestSource) {
    return {
      polygons: { p80: [], p50: [], p20: [], edge: [] },
      metrics: { avgRadius: 0, maxRadius: 0, effectiveSpeed: 0, avgFriction: 1, poa: 0, sector: "---" }
    };
  }

  /**
   * Расчет бюджета дистанции. 
   */
  const getBudget = (elapsedHrs: number, confidence: 'p80' | 'p50' | 'p20' | 'edge') => {
    const timeDist = avgSpeed * elapsedHrs;
    const [statR50, statR75, statR95] = STAT_RADII[subjectProfile.ageRange] || [2, 5, 10];
    
    switch(confidence) {
      case 'p80': return Math.min(timeDist * 0.7, statR50);
      case 'p50': return Math.min(timeDist * 1.0, statR75);
      case 'p20': return Math.max(Math.min(timeDist * 1.3, statR95), statR75 * 1.2);
      case 'edge': return Math.max(Math.min(timeDist * 1.8, statR95 * 2.0), statR95 * 1.1);
      default: return timeDist;
    }
  };

  const generateDijkstraPolygon = async (
    center: LatLng, 
    budgetKm: number,
    onStepProgress?: (p: number) => void
  ) => {
    if (!frictionData || frictionData.length === 0) return [];

    const gridSize = Math.sqrt(frictionData.length);
    const size = Math.floor(gridSize);
    
    const costMap = new Float32Array(frictionData.length).fill(Infinity);
    const minLat = frictionData[0].lat;
    const maxLat = frictionData[frictionData.length - 1].lat;
    const minLng = frictionData[0].lng;
    const maxLng = frictionData[frictionData.length - 1].lng;
    
    const latStep = (maxLat - minLat) / (size - 1);
    const lngStep = (maxLng - minLng) / (size - 1);
    const kmPerLat = 111.32;
    const kmPerLng = 111.32 * Math.cos(center.lat * Math.PI / 180);
    const cellDistKm = Math.sqrt(Math.pow(latStep * kmPerLat, 2) + Math.pow(lngStep * kmPerLng, 2));

    const startI = Math.round(((center.lat - minLat) / (maxLat - minLat)) * (size - 1));
    const startJ = Math.round(((center.lng - minLng) / (maxLng - minLng)) * (size - 1));
    
    if (startI < 0 || startI >= size || startJ < 0 || startJ >= size) return [];

    // Очередь с приоритетом (простая версия через сортировку батчей)
    const queue: [number, number, number][] = [[startI, startJ, 0]];
    costMap[startI * size + startJ] = 0;

    const reachablePoints: [number, number][] = [];

    let head = 0;
    const CHUNK_SIZE = 1500;
    
    while(head < queue.length) {
      if (head % (CHUNK_SIZE * 5) === 0) {
          const remaining = queue.slice(head).sort((a,b) => a[2] - b[2]);
          queue.length = head;
          queue.push(...remaining);
      }

      const currentBatchEnd = Math.min(head + CHUNK_SIZE, queue.length);
      
      for (; head < currentBatchEnd; head++) {
        const [i, j, cost] = queue[head];

        for(let di = -1; di <= 1; di++) {
          for(let dj = -1; dj <= 1; dj++) {
            if (di === 0 && dj === 0) continue;
            
            const ni = i + di;
            const nj = j + dj;
            
            if (ni >= 0 && ni < size && nj >= 0 && nj < size) {
              const frictionPoint = frictionData[ni * size + nj];
              const friction = frictionPoint.friction;
              if (friction < 0.05) continue; 

              const distMult = (di !== 0 && dj !== 0 ? 1.414 : 1.0);
              const stepCost = (cellDistKm * distMult) / friction;
              const newCost = cost + stepCost;

              if (newCost <= budgetKm && newCost < costMap[ni * size + nj]) {
                costMap[ni * size + nj] = newCost;
                queue.push([ni, nj, newCost]);
              }
            }
          }
        }
      }

      if (onStepProgress) {
        onStepProgress(Math.min(98, (head / (queue.length + 1)) * 100));
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        const cost = costMap[i * size + j];
        if (cost <= budgetKm) {
          reachablePoints.push([frictionData[i * size + j].lng, frictionData[i * size + j].lat]);
        }
      }
    }

    if (reachablePoints.length < 5) return null;
    
    let hullPoints = reachablePoints;
    if (reachablePoints.length > 2500) {
      const skip = Math.ceil(reachablePoints.length / 2500);
      hullPoints = reachablePoints.filter((_, idx) => idx % skip === 0);
    }
    
    try {
      const points = turf.featureCollection(hullPoints.map(p => turf.point(p)));
      const alpha = Math.max(0.6, cellDistKm * (reachablePoints.length > 2500 ? 5.0 : 3.5));
      const hull = turf.concave(points, { units: 'kilometers', maxEdge: alpha });

      if (hull) return hull as any;
      const convexHull = turf.convex(points);
      if (convexHull) return convexHull as any;
    } catch(e) {
      console.error("Geometry failed", e);
    }
    
    return null;
  };

  const mergePolygonsForLevel = async (level: 'p80' | 'p50' | 'p20' | 'edge', levelProgress: (p: number) => void) => {
    const elapsedMs = currentTime.getTime() - latestSource.timestamp.getTime();
    const elapsedHrs = Math.max(0.1, elapsedMs / (1000 * 60 * 60));
    const budget = getBudget(elapsedHrs, level);
    
    let combinedGeoJSON = await generateDijkstraPolygon(
      latestSource.location, 
      budget,
      (p) => levelProgress(p)
    );

    if (!combinedGeoJSON) return [];


    // CLIPPING WATER
    // Исключаем водные объекты из зон поиска для реализма
    if (scenario.waterPolygons && scenario.waterPolygons.length > 0) {
      try {
        const waterFeatures = scenario.waterPolygons
          .filter(p => p.length >= 3)
          .map(p => {
            const ring = p.map(c => [c.lng, c.lat]);
            // Убеждаемся в замкнутости для turf
            if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
              ring.push([...ring[0]]);
            }
            return turf.polygon([ring]);
          });
        
        if (waterFeatures.length > 0) {
          const waterCollection = turf.featureCollection(waterFeatures);
          const bigWater = turf.union(waterCollection);
          if (bigWater) {
            const diff = turf.difference(turf.featureCollection([combinedGeoJSON, bigWater]));
            if (diff) combinedGeoJSON = diff;
          }
        }
      } catch (e) {
        console.warn("Water clipping failed", e);
      }
    }

    try {
      if (combinedGeoJSON.geometry.type === "Polygon") {
        return [combinedGeoJSON.geometry.coordinates[0].map((c: any) => [c[1], c[0]])];
      } else if (combinedGeoJSON.geometry.type === "MultiPolygon") {
          const result: any[] = [];
          combinedGeoJSON.geometry.coordinates.forEach((p: any) => {
            if (p[0] && p[0].length > 3) {
              result.push(p[0].map((c: any) => [c[1], c[0]]));
            }
          });
          return result;
      }
    } catch (e) {
      console.error("Aggregation failed", e);
    }

    return [];
  };

  onProgress?.(5);
  const p80 = await mergePolygonsForLevel('p80', (p) => onProgress?.(5 + p * 0.23));
  const p50 = await mergePolygonsForLevel('p50', (p) => onProgress?.(28 + p * 0.23));
  const p20 = await mergePolygonsForLevel('p20', (p) => onProgress?.(51 + p * 0.23));
  const edge = await mergePolygonsForLevel('edge', (p) => onProgress?.(74 + p * 0.23));
  onProgress?.(100);

  const polygons = { p80, p50, p20, edge };

  // Рассчитываем актуальные метрики на основе построенных полигонов
  let actualMaxDist = 0;
  let reachedFrictionSum = 0;
  let reachedCount = 0;
  
  const p50Coords = Array.isArray(p50[0]) && Array.isArray(p50[0][0]) ? (p50 as any)[0] : p50;
  
  if (p50Coords && p50Coords.length > 0) {
    p50Coords.forEach((p: [number, number]) => {
      const d = turf.distance(
        turf.point([lastKnownPoint.lng, lastKnownPoint.lat]),
        turf.point([p[1], p[0]]),
        { units: 'kilometers' }
      );
      if (d > actualMaxDist) actualMaxDist = d;
    });
  }

  // Считаем среднюю фрикцию только для точек в p50 (реальный охват)
  // Это сделает метрики более живыми и зависимыми от конкретной местности
  frictionData.forEach(p => {
    // Проверка попадания в p50 для аналитики (грубая через радиус для скорости)
    const d = turf.distance(
      turf.point([lastKnownPoint.lng, lastKnownPoint.lat]),
      turf.point([p.lng, p.lat]),
      { units: 'kilometers' }
    );
    if (d <= actualMaxDist * 1.2) {
      reachedFrictionSum += p.friction;
      reachedCount++;
    }
  });

  const avgFriction = reachedCount > 0 ? reachedFrictionSum / reachedCount : terrainMod;

  // Стабильный идентификатор сектора на основе координат LKP
  const sectorHash = (Math.abs(lastKnownPoint.lat * 1000 + lastKnownPoint.lng * 1000) % 999)
    .toFixed(0)
    .padStart(3, '0');

  const results = {
    polygons,
    metrics: {
      avgRadius: actualMaxDist || (r50 * 0.4), 
      maxRadius: r95,
      effectiveSpeed: avgSpeed * avgFriction,
      avgFriction,
      // POA: более динамическая формула, зависящая от проходимости
      poa: Math.min(99.5, 75 + (avgFriction * 12) - (elapsedHrs * 2)),
      sector: `SEC-${sectorHash}`
    }
  };

  return results;
}

export function generateSearchArea(scenario: SearchScenario, currentTime: Date): DistributionCell[] {
  return [{ ...scenario.lastKnownPoint, probability: 1.0 }];
}
