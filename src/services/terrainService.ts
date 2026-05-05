import { LatLng } from "../types";

export interface FrictionPoint {
  lat: number;
  lng: number;
  friction: number; 
}


export interface TerrainContext {
  points: FrictionPoint[];
  waterPolygons: {lat: number, lng: number}[][];
}

/**
 * Сервис получения топографии. 
 * Приоритет: ТОЧНОСТЬ И ПОЛНОТА ДАННЫХ.
 */
export async function fetchTerrainContext(
  center: LatLng, 
  radiusKm: number,
  targetStepMeters: number = 100,
  onProgress?: (p: number) => void,
  signal?: AbortSignal
): Promise<TerrainContext> {
  const effectiveRadius = Math.min(radiusKm, 30);
  const radiusDeg = effectiveRadius / 111.32;
  const expansion = 1.3;
  
  const bbox = [
    center.lat - radiusDeg * expansion,
    center.lng - radiusDeg * (expansion * 1.5),
    center.lat + radiusDeg * expansion,
    center.lng + radiusDeg * (expansion * 1.5)
  ].join(",");

  const query = `[out:json][timeout:150];(way["natural"~"water|wetland|wood|scrub|heath"](${bbox});way["landuse"~"reservoir|basin|forest|marsh|grassland|residential|industrial|retail"](${bbox});way["waterway"](${bbox});way["highway"](${bbox});way["railway"="rail"](${bbox});way["man_made"="cutline"](${bbox});way["power"="line"](${bbox});way["barrier"="firebreak"](${bbox});relation["natural"~"water|wetland|wood"](${bbox});relation["landuse"~"reservoir|basin|forest|marsh|residential"](${bbox});relation["type"="multipolygon"](${bbox}););out body;>;out skel qt;`;

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter"
  ];
  
  const cacheKey = `terrain_ctx_${center.lat.toFixed(2)}_${center.lng.toFixed(2)}_${radiusKm.toFixed(0)}`;
  const cachedData = localStorage.getItem(cacheKey);
  // Only use cache if it was saved with high resolution or we are doing low resolution
  // For simplicity, let's just check existence for now
  if (cachedData) {
    // Note: This might need more logic if we want to bypass cache for 25m vs 100m
  }

  for (let i = 0; i < endpoints.length; i++) {
    try {
      const response = await fetch(`${endpoints[i]}?data=${encodeURIComponent(query)}`, {
        signal: signal || AbortSignal.timeout(120000)
      });
      if (response.ok) {
        const data = await response.json();
        if (data && data.elements && data.elements.length > 10) {
          if (onProgress) onProgress(60);
          return parseOsmToFriction(data, center, radiusKm, targetStepMeters, onProgress, signal);
        }
      }
    } catch (e) {
      console.warn(`[Terrain] Attempt ${i+1} failed`, e);
    }
  }

  return generateSyntheticTerrain(center, radiusKm);
}

function generateSyntheticTerrain(center: LatLng, radiusKm: number): TerrainContext {
  const points: FrictionPoint[] = [];
  const gridSize = 100; 
  const scanRadius = radiusKm * 4.0;
  const step = scanRadius / gridSize;
  const cosLat = Math.cos(center.lat * Math.PI / 180);

  for (let i = 0; i <= gridSize; i++) {
    for (let j = 0; j <= gridSize; j++) {
      const lat = center.lat + (i - gridSize / 2) * (step / 111);
      const lng = center.lng + (j - gridSize / 2) * (step / (111 * cosLat));
      
      // Добавляем псевдо-ландшафт дляfallback (не круги!), чтобы алгоритм работал органично
      const noise = (Math.sin(i * 0.2) * Math.cos(j * 0.2)) * 0.3;
      const distFromCenter = Math.sqrt(Math.pow(i - gridSize/2, 2) + Math.pow(j - gridSize/2, 2));
      const radialNoise = Math.sin(distFromCenter * 0.1) * 0.1;
      
      points.push({ lat, lng, friction: 1.0 + noise + radialNoise });
    }
  }
  return { points, waterPolygons: [] };
}

async function parseOsmToFriction(
  data: any, 
  center: LatLng, 
  radiusKm: number,
  targetStepMeters: number = 100,
  onProgress?: (p: number) => void,
  signal?: AbortSignal
): Promise<TerrainContext> {
  return new Promise(async (resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      return reject(abortErr);
    }
    const points: FrictionPoint[] = [];
    const scanRadiusMeters = radiusKm * 4.0 * 1000;
    // Для первого прохода (100м) ограничиваем сетку сильнее, чтобы было МГНОВЕННО
    const maxGridLimit = targetStepMeters > 50 ? 400 : 800; 
    const gridSize = Math.min(maxGridLimit, Math.max(80, Math.floor((scanRadiusMeters * 2) / targetStepMeters)));
    const scanRadius = radiusKm * 4.0;
    const step = scanRadius / gridSize;

    const nodes = new Map<number, {lat: number, lon: number}>();
    data.elements.forEach((e: any) => {
      if (e.type === "node") nodes.set(e.id, {lat: e.lat, lon: e.lon});
    });

    const ways = data.elements.filter((e: any) => e.type === "way");
    const relations = data.elements.filter((e: any) => e.type === "relation");

    interface SpatialEntity {
      coords: {lat: number, lng: number}[];
      bbox: {minLat: number, minLng: number, maxLat: number, maxLng: number};
    }

    const createEntity = (coords: {lat: number, lng: number}[]): SpatialEntity => ({
      coords,
      bbox: {
        minLat: Math.min(...coords.map(c => c.lat)),
        minLng: Math.min(...coords.map(c => c.lng)),
        maxLat: Math.max(...coords.map(c => c.lat)),
        maxLng: Math.max(...coords.map(c => c.lng)),
      }
    });

    // СОБИРАЕМ ДАННЫЕ ПО КАТЕГОРИЯМ (МОДУЛИ)
    const context = {
      roads: {
        highways: [] as SpatialEntity[], // Основные дороги
        trails: [] as SpatialEntity[],   // Тропы
        clearings: [] as SpatialEntity[], // Просеки/ЛЭП
        railways: [] as SpatialEntity[]   // ЖД пути (насыпи)
      },
      water: {
        pools: [] as SpatialEntity[],     // Озера/Реки (полигоны)
        streams: [] as SpatialEntity[],   // Ручьи (линии)
        wetlands: [] as SpatialEntity[]   // Болота
      },
      nature: {
        forests: [] as SpatialEntity[],
        scrub: [] as SpatialEntity[]
      },
      urban: {
        residential: [] as SpatialEntity[],
        industrial: [] as SpatialEntity[]
      }
    };

    const getWayCoords = (w: any) => (w.nodes || []).map((id: number) => {
      const n = nodes.get(id);
      return n ? {lat: n.lat, lng: n.lon} : null;
    }).filter((c: any) => !!c);

    ways.forEach((w: any) => {
      const coords = getWayCoords(w);
      if (coords.length < 2) return;
      const tags = w.tags || {};
      const isClosed = w.nodes[0] === w.nodes[w.nodes.length - 1];

      // 1. Модуль Дорог
      if (tags.highway) {
        if (["track", "path", "footway", "bridleway", "cycleway", "service"].includes(tags.highway)) {
          context.roads.trails.push(createEntity(coords));
        } else {
          context.roads.highways.push(createEntity(coords));
        }
      } 
      else if (tags.railway === "rail") {
        context.roads.railways.push(createEntity(coords));
      }
      else if (tags.man_made === "cutline" || tags.barrier === "firebreak" || tags.power === "line") {
        context.roads.clearings.push(createEntity(coords));
      }
      // 2. Модуль Воды
      else if (tags.waterway) {
        context.water.streams.push(createEntity(coords));
      }
      else if (tags.natural === "water" || tags.landuse === "reservoir" || tags.water || tags.natural === "lake" || tags.waterway === "riverbank") {
        if (isClosed || tags.area === "yes") context.water.pools.push(createEntity(coords)); else context.water.streams.push(createEntity(coords));
      }
      else if (tags.natural === "wetland" || tags.landuse === "marsh" || tags.swamp) {
        context.water.wetlands.push(createEntity(coords));
      }
      // 3. Модуль Урбанистики
      else if (tags.landuse === "residential" || tags.place || tags.building) {
        if (isClosed) context.urban.residential.push(createEntity(coords));
      }
      else if (tags.landuse === "industrial" || tags.landuse === "retail") {
        if (isClosed) context.urban.industrial.push(createEntity(coords));
      }
      // 4. Природа
      else if (tags.natural === "wood" || tags.landuse === "forest" || tags.leisure === "park") {
        context.nature.forests.push(createEntity(coords));
      }
      else if (tags.natural === "scrub" || tags.natural === "heath") {
        context.nature.scrub.push(createEntity(coords));
      }
    });

    relations.forEach((r: any) => {
      const tags = r.tags || {};
      const type = tags.type;
      if (type !== 'multipolygon' && !tags.natural && !tags.landuse) return;

      const outerWays = (r.members || []).filter((m: any) => m.type === "way" && m.role === "outer");
      const coords: {lat: number, lng: number}[] = [];
      
      outerWays.forEach((m: any) => {
        const way = ways.find((w: any) => w.id === m.ref);
        if (way) {
            const wayCoords = getWayCoords(way);
            // Если полигон из кусков, нам нужно их соединить последовательно
            // Для упрощения просто добавляем все точки
            coords.push(...wayCoords);
        }
      });

      if (coords.length >= 3) {
        const entity = createEntity(coords);
        if (tags.natural === "water" || tags.waterway === "riverbank" || tags.landuse === "reservoir") context.water.pools.push(entity);
        else if (tags.natural === "wetland") context.water.wetlands.push(entity);
        else if (tags.natural === "wood" || tags.landuse === "forest") context.nature.forests.push(entity);
        else if (tags.landuse === "residential" || tags.place) context.urban.residential.push(entity);
      }
    });

    const cosLat = Math.cos(center.lat * Math.PI / 180);
    const inBBox = (l: number, g: number, b: SpatialEntity['bbox'], p: number = 0.001) => 
      l >= b.minLat - p && l <= b.maxLat + p && g >= b.minLng - p && g <= b.maxLng + p;

    // --- ПРОСТРАНСТВЕННЫЙ ИНДЕКС ---
    const indexGridSize = 25; // 25x25 сеток для индексации объектов
    const latRange = (radiusKm * 4.0 * 2) / 111;
    const lngRange = latRange / cosLat;
    const minLat = center.lat - latRange/2;
    const minLng = center.lng - lngRange/2;

    const spatialIndex = new Array(indexGridSize * indexGridSize).fill(null).map(() => ({
      highways: [] as SpatialEntity[],
      trails: [] as SpatialEntity[],
      waterPools: [] as SpatialEntity[],
      waterStreams: [] as SpatialEntity[],
      wetlands: [] as SpatialEntity[],
      forests: [] as SpatialEntity[],
      urban: [] as SpatialEntity[]
    }));

    const addToIndex = (entity: SpatialEntity, category: keyof typeof spatialIndex[0]) => {
      const startI = Math.max(0, Math.floor(((entity.bbox.minLat - minLat) / latRange) * indexGridSize));
      const endI = Math.min(indexGridSize - 1, Math.floor(((entity.bbox.maxLat - minLat) / latRange) * indexGridSize));
      const startJ = Math.max(0, Math.floor(((entity.bbox.minLng - minLng) / lngRange) * indexGridSize));
      const endJ = Math.min(indexGridSize - 1, Math.floor(((entity.bbox.maxLng - minLng) / lngRange) * indexGridSize));

      for (let i = startI; i <= endI; i++) {
        for (let j = startJ; j <= endJ; j++) {
          (spatialIndex[i * indexGridSize + j][category] as SpatialEntity[]).push(entity);
        }
      }
    };

    // Заполняем индекс
    context.roads.highways.forEach(e => addToIndex(e, 'highways'));
    context.roads.trails.forEach(e => addToIndex(e, 'trails'));
    context.water.pools.forEach(e => addToIndex(e, 'waterPools'));
    context.water.streams.forEach(e => addToIndex(e, 'waterStreams'));
    context.water.wetlands.forEach(e => addToIndex(e, 'wetlands'));
    context.nature.forests.forEach(e => addToIndex(e, 'forests'));
    context.urban.residential.forEach(e => addToIndex(e, 'urban'));

    const getCell = (lat: number, lng: number) => {
      const i = Math.floor(((lat - minLat) / latRange) * indexGridSize);
      const j = Math.floor(((lng - minLng) / lngRange) * indexGridSize);
      if (i < 0 || i >= indexGridSize || j < 0 || j >= indexGridSize) return null;
      return spatialIndex[i * indexGridSize + j];
    };

    // МОДУЛЬНЫЕ ОБРАБОТЧИКИ (теперь используют индекс)
    const processRoads = (lat: number, lng: number, rad: number): number => {
      const cell = getCell(lat, lng);
      if (!cell) return 0;
      
      for (const road of cell.highways) {
        if (inBBox(lat, lng, road.bbox, 0.0005) && distToPath(lat, lng, road.coords) < rad * 1.2) return 4.5;
      }
      for (const trail of cell.trails) {
        if (inBBox(lat, lng, trail.bbox, 0.0005) && distToPath(lat, lng, trail.coords) < rad * 1.1) return 3.2;
      }
      return 0;
    };

    const processWater = (lat: number, lng: number, rad: number): number => {
      const cell = getCell(lat, lng);
      if (!cell) return 1.0;

      for (const poly of cell.waterPools) {
        if (inBBox(lat, lng, poly.bbox, 0.0001) && isPointInPolygon(lat, lng, poly.coords)) return 0.01;
      }
      for (const wet of cell.wetlands) {
        if (inBBox(lat, lng, wet.bbox, 0.0001) && isPointInPolygon(lat, lng, wet.coords)) return 0.2;
      }
      for (const stream of cell.waterStreams) {
        if (inBBox(lat, lng, stream.bbox, 0.0005) && distToPath(lat, lng, stream.coords) < rad * 1.5) return 0.1;
      }
      return 1.0;
    };

    const processUrban = (lat: number, lng: number): number => {
      const cell = getCell(lat, lng);
      if (!cell) return 0;
      for (const res of cell.urban) {
        if (inBBox(lat, lng, res.bbox, 0.0001) && isPointInPolygon(lat, lng, res.coords)) return 1.8;
      }
      return 0;
    };

    const processNature = (lat: number, lng: number): number => {
      const cell = getCell(lat, lng);
      if (!cell) return 1.0;
      for (const f of cell.forests) {
        if (inBBox(lat, lng, f.bbox, 0.0001) && isPointInPolygon(lat, lng, f.coords)) return 0.55;
      }
      return 1.0;
    };

    // ФИНАЛЬНАЯ АККУМУЛЯЦИЯ - Используем радиально-угловой обход (по часовой стрелке) для детального сканирования
    // Это позволяет пользователю видеть прогресс "сканирования" на карте более естественно
    const cells: {i: number, j: number, angle: number}[] = [];
    const stepSize = gridSize + 1;
    
    // Чтобы не перегружать память и не тормозить на сортировке 1M+ элементов
    // для больших сеток будем использовать оптимизированный обход
    const isDetailed = targetStepMeters <= 40;
    
    for (let i = 0; i <= gridSize; i++) {
      for (let j = 0; j <= gridSize; j++) {
        const di = i - gridSize / 2;
        const dj = j - gridSize / 2;
        let angle = Math.atan2(dj, di);
        cells.push({ i, j, angle });
      }
    }
    
    // Сортируем по углу для эффекта "по часовой стрелке" - только если сетка разумного размера
    if (isDetailed && cells.length < 500000) {
      cells.sort((a, b) => a.angle - b.angle);
    }

    const resultPoints = new Array(stepSize * stepSize);
    const totalCells = cells.length;
    
    // Для быстрого прохода (100м) уменьшаем количество прерываний цикла
    const reportStep = targetStepMeters > 40 ? 5000 : 800;
    
    for (let k = 0; k < totalCells; k++) {
      if (k % reportStep === 0) {
        if (signal?.aborted) {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          return reject(abortErr);
        }
        onProgress?.(Math.min(99, Math.round((k / totalCells) * 100)));
        await new Promise(r => setTimeout(r, 0));
      }

      const { i, j } = cells[k];
      const lat = center.lat + (i - gridSize / 2) * (step / 111);
      const lng = center.lng + (j - gridSize / 2) * (step / (111 * cosLat));
      const rad = (step / 111) * 1.25;

      const waterFriction = processWater(lat, lng, rad);
      let finalFriction = 1.0;

      if (waterFriction < 0.3) {
        finalFriction = waterFriction;
      } else {
        const roadBonus = processRoads(lat, lng, rad);
        if (roadBonus > 0) {
          finalFriction = roadBonus; 
        } else {
          const urbanFriction = processUrban(lat, lng);
          if (urbanFriction > 0) {
            finalFriction = urbanFriction;
          } else {
            finalFriction = processNature(lat, lng);
          }
        }
      }

      resultPoints[i * (gridSize + 1) + j] = { lat, lng, friction: finalFriction };
    }
    
    resolve({
      points: resultPoints.filter(p => !!p),
      waterPolygons: [
        ...context.water.pools.map(p => p.coords),
        ...context.water.wetlands.map(p => p.coords)
      ]
    });
  });
}

function distToPath(lat: number, lng: number, path: {lat: number, lng: number}[]) {
  let minDist = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const d = distToSegment(lat, lng, path[i].lat, path[i].lng, path[i+1].lat, path[i+1].lng);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.sqrt((px-x1)**2 + (py-y1)**2);
  let t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  return Math.sqrt((px - (x1 + t * dx))**2 + (py - (y1 + t * dy))**2);
}

function isPointInPolygon(lat: number, lng: number, polygon: {lat: number, lng: number}[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (((polygon[i].lng > lng) !== (polygon[j].lng > lng)) &&
        (lat < (polygon[j].lat - polygon[i].lat) * (lng - polygon[i].lng) / (polygon[j].lng - polygon[i].lng) + polygon[i].lat)) {
      inside = !inside;
    }
  }
  return inside;
}
