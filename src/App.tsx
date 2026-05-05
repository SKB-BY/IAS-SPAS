/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, ReactNode } from 'react';
import { 
  Radar, 
  Map as MapIcon, 
  Settings, 
  User, 
  Clock, 
  Navigation, 
  Activity,
  ChevronRight,
  Search,
  AlertTriangle,
  LocateFixed,
  Mountain,
  Download,
  History
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { MapContainer, TileLayer, Polygon, Marker, Popup, useMap, Circle, LayerGroup, Polyline, Rectangle, Tooltip } from 'react-leaflet';
import L from 'leaflet';
import JSZip from 'jszip';
import { SearchScenario, SubjectProfileData, DistributionCell, LogEntry, TerrainType, Clue, LatLng } from './types';
import * as turf from '@turf/turf';
import { 
  AGE_LABELS, 
  GENDER_LABELS, 
  HEALTH_LABELS, 
  ROLE_LABELS, 
  TERRAIN_LABELS,
  BASE_SPEEDS, 
  HEALTH_MODIFIERS, 
  ROLE_MODIFIERS, 
  TERRAIN_MODIFIERS,
  MAP_LAYERS,
  DEFAULT_LKP 
} from './constants';
import { generateOrganicZones } from './lib/landsar-engine';
import { fetchTerrainContext } from './services/terrainService';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// Исправление иконок маркеров по умолчанию в Leaflet для React
// @ts-ignore
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Помощник для форматирования времени
const formatDuration = (ms: number) => {
  const mins = Math.floor(ms / (1000 * 60));
  if (mins < 60) return `${mins}м`;
  const hrs = (mins / 60).toFixed(1);
  return `${hrs}ч`;
};

// Компонент для визуализации дистанций и траектории
function MapTrajectory({ ct, clues, startTime }: { ct: LatLng, clues: Clue[], startTime: Date }) {
  // Sort entries by time including start time (LKP)
  const trajectoryPoints = [
    { location: ct, timestamp: startTime, isLKP: true },
    ...clues.map(c => ({ location: c.location, timestamp: c.timestamp, isLKP: false }))
  ].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  const elements: React.ReactNode[] = [];

  for (let i = 0; i < trajectoryPoints.length - 1; i++) {
    const p1 = trajectoryPoints[i];
    const p2 = trajectoryPoints[i + 1];
    
    const timeDiff = p2.timestamp.getTime() - p1.timestamp.getTime();
    const midPoint: [number, number] = [
      (p1.location.lat + p2.location.lat) / 2,
      (p1.location.lng + p2.location.lng) / 2
    ];

    elements.push(
      <Polyline 
        key={`traj-line-${i}`}
        positions={[[p1.location.lat, p1.location.lng], [p2.location.lat, p2.location.lng]]}
        color={p2.isLKP ? "#94a3b8" : "#fb923c"}
        weight={2}
        dashArray="10, 10"
        opacity={0.6}
      >
        <Tooltip permanent direction="center" className="bg-transparent border-none shadow-none text-[10px] font-bold text-orange-400 p-0 pointer-events-none">
          <div className="bg-neutral-900/80 px-1.5 py-0.5 rounded-full border border-orange-500/30">
            ∆ {formatDuration(timeDiff)}
          </div>
        </Tooltip>
      </Polyline>
    );
  }

  // Trajectory cone from last movement
  if (trajectoryPoints.length >= 2) {
    const last = trajectoryPoints[trajectoryPoints.length - 1];
    const prev = trajectoryPoints[trajectoryPoints.length - 2];
    
    try {
      const bearing = turf.bearing(turf.point([prev.location.lng, prev.location.lat]), turf.point([last.location.lng, last.location.lat]));
      const dist = turf.distance(turf.point([prev.location.lng, prev.location.lat]), turf.point([last.location.lng, last.location.lat]));
      
      const coneLen = Math.max(2, dist * 0.8);
      const p1 = turf.destination(turf.point([last.location.lng, last.location.lat]), coneLen, bearing - 30, { units: 'kilometers' });
      const p2 = turf.destination(turf.point([last.location.lng, last.location.lat]), coneLen, bearing + 30, { units: 'kilometers' });
      
      const conePoly = turf.polygon([[
          [last.location.lng, last.location.lat],
          p1.geometry.coordinates,
          p2.geometry.coordinates,
          [last.location.lng, last.location.lat]
      ]]);
      
      elements.push(
        <Polygon 
          key="traj-cone"
          positions={conePoly.geometry.coordinates[0].map(([lng, lat]) => [lat, lng])}
          pathOptions={{
            color: "#fb923c",
            fillColor: "#fb923c",
            fillOpacity: 0.1,
            weight: 1,
            dashArray: "5, 5"
          }}
        />
      );
    } catch (e) {
      console.warn("Cone calculation failed", e);
    }
  }
  
  return <>{elements}</>;
}

// Компонент для обработки начальной установки вида и событий карты
function MapEvents({ 
  onLongPress,
  onContextMenu,
  onCenterRequest 
}: { 
  onLongPress: (latlng: L.LatLng) => void,
  onContextMenu: (latlng: L.LatLng, x: number, y: number) => void,
  onCenterRequest: (map: L.Map) => void 
}) {
  const map = useMap();
  const initialized = useRef(false);
  
  useEffect(() => {
    if (!initialized.current) {
      onCenterRequest(map);
      initialized.current = true;
    }
  }, [onCenterRequest, map]);

  useEffect(() => {
    map.on('contextmenu', (e) => {
      onContextMenu(e.latlng, e.originalEvent.clientX, e.originalEvent.clientY);
    });
    return () => {
      map.off('contextmenu');
    };
  }, [map, onContextMenu]);

  return null;
}

function OffScreenIndicator({ target, zones }: { target: { lat: number, lng: number }, zones: [number, number][][] }) {
  const map = useMap();
  const [isVisible, setIsVisible] = useState(false);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    const checkVisibility = () => {
      const bounds = map.getBounds();
      const center = map.getCenter();
      const isLkpVisible = bounds.contains(target);
      
      setIsVisible(!isLkpVisible);
      
      if (!isLkpVisible) {
        // Расчет вектора К цели
        const dy = target.lat - center.lat;
        const dx = (target.lng - center.lng) * Math.cos(center.lat * Math.PI / 180);
        // Угол для позиционирования и поворота иконки
        const angleDegrees = Math.atan2(dx, dy) * 180 / Math.PI;
        setRotation(angleDegrees);
      }
    };

    map.on('move', checkVisibility);
    checkVisibility();
    return () => { map.off('move', checkVisibility); };
  }, [map, target]);

  if (!isVisible) return null;

  const handleClick = () => {
    const allPoints = zones.flat();
    if (allPoints.length > 0) {
      const bounds = L.latLngBounds(allPoints.map(p => [p[0], p[1]]));
      map.flyToBounds(bounds, { padding: [100, 100], duration: 1.5 });
    } else {
      map.flyTo([target.lat, target.lng], 13);
    }
  };

  return (
    <motion.div 
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      className="absolute inset-0 pointer-events-none z-[1001]"
    >
      <div className="absolute inset-0 flex items-center justify-center">
        <button 
          onClick={handleClick}
          className="pointer-events-auto shrink-0 w-12 h-12 bg-orange-600 rounded-full shadow-[0_0_30px_rgba(234,88,12,0.7)] border-2 border-white/40 flex items-center justify-center text-white transition-all hover:scale-110 active:scale-95 group"
          style={{ 
            transform: `rotate(${rotation}deg) translateY(-160px) rotate(${-rotation}deg)` 
          }}
        >
          <div style={{ transform: `rotate(${rotation - 45}deg)` }} className="transition-transform duration-300">
            <Navigation className="w-6 h-6 fill-current" />
          </div>
          <div className="absolute -bottom-10 left-1/2 -translate-x-1/2 bg-neutral-900 border border-orange-500/40 px-3 py-1 rounded text-[9px] font-black whitespace-nowrap text-orange-500 shadow-2xl backdrop-blur-sm uppercase tracking-widest animate-pulse">
            РАЙОН ПОИСКА
          </div>
        </button>
      </div>
    </motion.div>
  );
}

export default function App() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isTelemetryCollapsed, setIsTelemetryCollapsed] = useState(false);
  const [isLayersMenuOpen, setIsLayersMenuOpen] = useState(false);
  const [activeLayerIndex, setActiveLayerIndex] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [terrainResolution, setTerrainResolution] = useState<100 | 25>(100);
  const [scanProgress, setScanProgress] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ latlng: L.LatLng, x: number, y: number } | null>(null);
  const [clueModal, setClueModal] = useState<{ latlng: L.LatLng, editClueId?: string } | null>(null);
  const [lkpModal, setLkpModal] = useState<{ latlng: L.LatLng } | null>(null);
  const [editingMarker, setEditingMarker] = useState<{ type: 'LKP' | 'CLUE', id?: string, latlng: L.LatLng } | null>(null);
  const [showTerrainAnalysis, setShowTerrainAnalysis] = useState(false);
  const [zones, setZones] = useState<{p80: any, p50: any, p20: any, edge: any}>({ p80: [], p50: [], p20: [], edge: [] });
  const [metrics, setMetrics] = useState({
    avgRadius: 0,
    maxRadius: 0,
    effectiveSpeed: 0,
    avgFriction: 0,
    poa: 0,
    sector: '---'
  });
  const [isCalculating, setIsCalculating] = useState(false);
  const [calcProgress, setCalcProgress] = useState(0);
  
  const [scenario, setScenario] = useState<SearchScenario>({
    id: 'rescue-001',
    name: 'Операция: Поиск',
    startTime: new Date(),
    initialLocation: null,
    lastKnownPoint: null,
    clues: [],
    logs: [{
      id: 'log-001',
      timestamp: new Date(),
      message: 'Задание инициализировано',
      type: 'system'
    }],
    terrainType: 'mixed',
    subjectProfile: {
      gender: 'male',
      ageRange: 'adult_18_28',
      health: 'healthy',
      role: 'none'
    },
  });

  const addLog = (message: string, type: LogEntry['type'] = 'action') => {
    setScenario(s => ({
      ...s,
      logs: [
        {
          id: `log-${Date.now()}`,
          timestamp: new Date(),
          message,
          type
        },
        ...s.logs
      ]
    }));
  };

  const exportToKMZ = async () => {
    const zip = new JSZip();
    
    // Build KML content
    let kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${scenario.name}</name>
    <Style id="p80_style">
      <LineStyle><color>ff4aa316</color><width>2</width></LineStyle>
      <PolyStyle><color>584aa316</color></PolyStyle>
    </Style>
    <Style id="p50_style">
      <LineStyle><color>ff0c58ea</color><width>2</width></LineStyle>
      <PolyStyle><color>330c58ea</color></PolyStyle>
    </Style>
    <Style id="p20_style">
      <LineStyle><color>ff08b3ea</color><width>2</width></LineStyle>
      <PolyStyle><color>1a08b3ea</color></PolyStyle>
    </Style>
    <Style id="edge_style">
      <LineStyle><color>ff2626dc</color><width>2</width></LineStyle>
      <PolyStyle><color>0d2626dc</color></PolyStyle>
    </Style>
    <Style id="lkp_style">
      <IconStyle><scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/orange-circle.png</href></Icon></IconStyle>
    </Style>
    <Style id="clue_style">
      <IconStyle><scale>1.0</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle>
    </Style>
    `;

    // Add Zones
    if (zones.p80.length > 0) {
      kml += `<Placemark><name>Зона 80%</name><styleUrl>#p80_style</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>${zones.p80.map(p => `${p[1]},${p[0]},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    }
    if (zones.p50.length > 0) {
      kml += `<Placemark><name>Зона 50%</name><styleUrl>#p50_style</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>${zones.p50.map(p => `${p[1]},${p[0]},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    }
    if (zones.p20.length > 0) {
      kml += `<Placemark><name>Зона 20%</name><styleUrl>#p20_style</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>${zones.p20.map(p => `${p[1]},${p[0]},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    }
    if (zones.edge.length > 0) {
      kml += `<Placemark><name>Граница (Edge)</name><styleUrl>#edge_style</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>${zones.edge.map(p => `${p[1]},${p[0]},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    }

    // Add LKP
    if (scenario.lastKnownPoint) {
      kml += `
    <Placemark>
      <name>ЦТ ПОИСКА</name>
      <styleUrl>#lkp_style</styleUrl>
      <Point>
        <coordinates>${scenario.lastKnownPoint.lng},${scenario.lastKnownPoint.lat},0</coordinates>
      </Point>
    </Placemark>`;
    }

    // Add Clues
    scenario.clues.forEach(clue => {
      kml += `
    <Placemark>
      <name>След: ${clue.description}</name>
      <description>Время: ${clue.timestamp.toLocaleString()}</description>
      <styleUrl>#clue_style</styleUrl>
      <Point>
        <coordinates>${clue.location.lng},${clue.location.lat},0</coordinates>
      </Point>
    </Placemark>`;
    });

    kml += `
  </Document>
</kml>`;

    zip.file("doc.kml", kml);
    const content = await zip.generateAsync({
      type: "blob",
      mimeType: "application/vnd.google-earth.kmz"
    });
    const url = URL.createObjectURL(content);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${scenario.name.replace(/\s+/g, '_')}_export.kmz`;
    a.click();
    URL.revokeObjectURL(url);
    addLog('Задание экспортировано в KMZ', 'action');
  };

  const [coordInput, setCoordInput] = useState('');
  const [currentTime, setCurrentTime] = useState(new Date());
  const [updateInterval, setUpdateInterval] = useState(5);
  const [calculationTime, setCalculationTime] = useState(new Date());

  // Живые часы симуляции
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Эффект для периодического обновления расчетного времени (для зон)
  useEffect(() => {
    // Немедленное обновление при смене LKP, времени начала или улик
    setCalculationTime(new Date());
  }, [scenario.lastKnownPoint, scenario.startTime, scenario.clues]);

  useEffect(() => {
    const timer = setInterval(() => {
      setCalculationTime(new Date());
    }, updateInterval * 60 * 1000);
    return () => clearInterval(timer);
  }, [updateInterval]);

  // Автоматический топографический анализ (двухэтапный: 100м -> 25м)
  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();
    if (!scenario.lastKnownPoint) return;

    const runAnalysis = async () => {
      setIsScanning(true);
      setScanProgress(0);
      setTerrainResolution(100);
      
      const baseSpeed = BASE_SPEEDS[scenario.subjectProfile.ageRange] || 2.5;
      const elapsedHrs = Math.max(0.5, (calculationTime.getTime() - scenario.startTime.getTime()) / (1000 * 60 * 60));
      const decayFactor = elapsedHrs > 48 ? 0.7 : 1.0;
      const fetchRadius = Math.min(30, Math.max(10, baseSpeed * elapsedHrs * 3.0 * decayFactor)); 
      
      try {
        // ЭТАП 1: Быстрая топография (100 метров)
        const context100 = await fetchTerrainContext(
          scenario.lastKnownPoint!, 
          fetchRadius, 
          100,
          (p) => { if (isMounted) setScanProgress(Math.round(p * 0.3)); },
          controller.signal
        );
        
        if (!isMounted || controller.signal.aborted) return;

        setScenario(s => ({ 
          ...s, 
          frictionData: context100.points,
          waterPolygons: context100.waterPolygons,
          terrainType: 'mixed'
        }));

        // ЭТАП 2: Детальная топография (25 метров) - запускаем сразу
        setTerrainResolution(25);
        setScanProgress(30);
        
        const context25 = await fetchTerrainContext(
          scenario.lastKnownPoint!, 
          fetchRadius, 
          25,
          (p) => { if (isMounted) setScanProgress(30 + Math.round(p * 0.7)); },
          controller.signal
        );

        if (isMounted && !controller.signal.aborted) {
          const frictionPoints = context25.points;
          const forestPoints = frictionPoints.filter(p => p.friction < 0.8 && p.friction > 0.01).length;
          const forestRatio = forestPoints / frictionPoints.length;
          
          let detectedTerrain: TerrainType = 'mixed';
          if (forestRatio > 0.6) detectedTerrain = 'forest';
          else if (forestRatio < 0.2) detectedTerrain = 'field';

          setScenario(s => ({ 
            ...s, 
            terrainType: detectedTerrain,
            frictionData: frictionPoints,
            waterPolygons: context25.waterPolygons,
            logs: [
              {
                id: Math.random().toString(36).substr(2, 9),
                timestamp: new Date(),
                type: 'action',
                message: `Топография уточнена до 25м (${frictionPoints.length} точек)`
              },
              ...s.logs
            ]
          }));
          setScanProgress(100);
          setTimeout(() => { if (isMounted) setIsScanning(false); }, 400);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          console.log("Analysis cancelled");
        } else {
          console.error("Terrain analysis failed:", err);
          if (isMounted) setIsScanning(false);
        }
      }
    };

    const handler = setTimeout(runAnalysis, 2000);
    return () => { 
      isMounted = false; 
      clearTimeout(handler); 
      controller.abort();
    };
  }, [scenario.lastKnownPoint?.lat, scenario.lastKnownPoint?.lng, scenario.subjectProfile.ageRange]);
  
  const referenceTime = scenario.lastKnownPointSetAt || scenario.startTime;
  const elapsedHours = Math.max(0.1, (calculationTime.getTime() - referenceTime.getTime()) / (1000 * 60 * 60));
  
  // Расчет скорости на основе профиля
  const baseSpeed = BASE_SPEEDS[scenario.subjectProfile.ageRange];
  const healthMod = HEALTH_MODIFIERS[scenario.subjectProfile.health];
  const roleMod = ROLE_MODIFIERS[scenario.subjectProfile.role];
  const terrainMod = TERRAIN_MODIFIERS[scenario.terrainType] || 1.0;
  const avgSpeed = baseSpeed * healthMod * roleMod * terrainMod;
  
  // Основной цикл расчетов зон поиска
  useEffect(() => {
    let isMounted = true;
    
    async function updateZones() {
      if (scenario.lastKnownPoint && scenario.frictionData && scenario.frictionData.length > 0) {
        setIsCalculating(true);
        setCalcProgress(0);
        try {
          const results = await generateOrganicZones(scenario, calculationTime, (p) => {
            if (isMounted) setCalcProgress(Math.round(p));
          });
          if (isMounted) {
            setZones(results.polygons);
            setMetrics(results.metrics);
          }
        } catch (error) {
          console.error("Calculation failed:", error);
        } finally {
          if (isMounted) {
            setIsCalculating(false);
            setCalcProgress(0);
          }
        }
      } else {
        setZones({ p80: [], p50: [], p20: [], edge: [] });
        setMetrics({ avgRadius: 0, maxRadius: 0, effectiveSpeed: 0, avgFriction: 0, poa: 0, sector: '---' });
      }
    }

    updateZones();
    return () => { isMounted = false; };
  }, [scenario.lastKnownPoint, scenario.frictionData, calculationTime, scenario.clues]);

  const handleCoordsChange = (val: string) => {
    setCoordInput(val);
    const parts = val.split(/[, ]+/);
    if (parts.length === 2) {
      const lat = parseFloat(parts[0]);
      const lng = parseFloat(parts[1]);
      if (!isNaN(lat) && !isNaN(lng)) {
        setScenario(s => ({ ...s, lastKnownPoint: { lat, lng }, lastKnownPointSetAt: new Date() }));
      }
    }
  };

  // Синхронизация ввода координат, если сценарий меняется (например, с карты)
  useEffect(() => {
    if (scenario.lastKnownPoint) {
      setCoordInput(`${scenario.lastKnownPoint.lat.toFixed(6)}, ${scenario.lastKnownPoint.lng.toFixed(6)}`);
    } else {
      setCoordInput('');
    }
  }, [scenario.lastKnownPoint]);

  const toggleLayer = () => {
    setActiveLayerIndex((prev) => (prev + 1) % MAP_LAYERS.length);
  };

  return (
    <div className="flex h-screen bg-[#050608] text-neutral-300 font-sans overflow-hidden md:border-4 border-neutral-900 selection:bg-orange-500/30">
      {/* Боковая панель управления - С учетом Safe Area на мобильных */}
      <AnimatePresence>
        {(isSidebarOpen || window.innerWidth >= 768) && (
          <motion.aside 
            initial={{ x: -400 }}
            animate={{ x: 0 }}
            exit={{ x: -400 }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            className={cn(
              "fixed md:relative inset-y-0 left-0 w-full max-w-[320px] md:w-80 border-r border-neutral-800 flex flex-col bg-[#08090b] z-[3000] shadow-2xl",
              !isSidebarOpen && "hidden md:flex"
            )}
            style={{ 
              paddingTop: 'env(safe-area-inset-top)',
              paddingBottom: 'env(safe-area-inset-bottom)'
            }}
          >
            <div className="p-5 border-b border-neutral-800 bg-black/40 backdrop-blur-md flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="relative group">
                  <div className="absolute -inset-1 bg-orange-600/20 rounded-full blur opacity-40 group-hover:opacity-75 transition duration-500"></div>
                  <img 
                    src="/logo.png" 
                    alt="Логотип" 
                    referrerPolicy="no-referrer"
                    className="relative h-9 w-9 object-contain drop-shadow-[0_0_10px_rgba(234,88,12,0.3)]" 
                  />
                  <div className="absolute -bottom-1 -right-2 bg-orange-600 text-white text-[6px] px-1 rounded font-black border border-white/20 shadow-lg">V1.0</div>
                </div>
                <div>
                  <h1 className="font-black text-sm tracking-tight text-neutral-100 uppercase leading-none mb-0.5">СПАС ТАКТИКА</h1>
                  <p className="text-[7px] uppercase tracking-[0.15em] text-neutral-500 font-black">МОДУЛЬ ВИЗУАЛИЗАЦИИ ПОИСКА</p>
                </div>
              </div>
              <button 
                onClick={() => setIsSidebarOpen(false)} 
                className="md:hidden p-2.5 bg-neutral-900 border border-neutral-800 rounded-lg text-neutral-400 hover:text-white active:scale-95 transition-all shadow-lg"
              >
                <ChevronRight className="w-5 h-5 rotate-180" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto custom-scrollbar pb-20">
              <Section title="Данные Задания">
                <div className="space-y-4">
                  <div>
                    <Label>Название Задания</Label>
                    <div className="p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg font-mono text-[11px] flex gap-2 items-center">
                      <Search className="w-4 h-4 opacity-40 shrink-0" />
                      <input 
                        type="text" 
                        className="bg-transparent w-full outline-none text-neutral-100"
                        value={scenario.name}
                        onChange={(e) => setScenario(s => ({ ...s, name: e.target.value }))}
                        onBlur={(e) => addLog(`Mission renamed to: ${e.target.value}`)}
                        placeholder="Введите название..."
                      />
                    </div>
                  </div>
                </div>
              </Section>


              <Section title="Настройки Системы">
                <div className="space-y-4">
                  {/* Переключатель анализа местности */}
                  <div className="flex items-center justify-between p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg">
                    <div className="flex items-center gap-2">
                      <Activity className={cn("w-4 h-4", showTerrainAnalysis ? "text-blue-500" : "text-neutral-500")} />
                      <span className="text-[10px] font-mono uppercase text-neutral-300">Визуализация преград</span>
                    </div>
                    <button 
                      onClick={() => setShowTerrainAnalysis(!showTerrainAnalysis)}
                      className={cn(
                        "w-10 h-5 rounded-full transition-all relative border border-neutral-700",
                        showTerrainAnalysis ? "bg-blue-600/50" : "bg-neutral-800"
                      )}
                    >
                      <div className={cn(
                        "absolute top-0.5 bottom-0.5 w-3.5 bg-white rounded-full transition-all",
                        showTerrainAnalysis ? "right-0.5" : "left-0.5"
                      )} />
                    </button>
                  </div>
                  {showTerrainAnalysis && (
                    <motion.div 
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      className="p-3 bg-neutral-900/50 rounded-lg border border-neutral-800/50 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-blue-500" />
                        <span className="text-[9px] uppercase font-mono text-neutral-400">Водная преграда </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-cyan-600" />
                        <span className="text-[9px] uppercase font-mono text-neutral-400">Заболоченная местность</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-emerald-800" />
                        <span className="text-[9px] uppercase font-mono text-neutral-400">Труднопроходимый лес</span>
                      </div>
                      <div className="mt-2 pt-2 border-t border-neutral-800/50">
                        <p className="text-[7px] uppercase font-mono text-neutral-500">
                          Статус данных: {scenario.frictionData?.length ? (
                            scenario.frictionData[0].friction === 1.0 && scenario.frictionData.every(p => p.friction === 1.0) 
                              ? "Модель (может быть пусто)" 
                              : "Данные OSM"
                          ) : "Нет данных"}
                        </p>
                      </div>
                    </motion.div>
                  )}

                  <div>
                    <Label>Интервал обновления района</Label>
                    <div className="bg-neutral-900/40 border border-neutral-800 rounded-lg overflow-hidden">
                      <div className="h-[90px] overflow-y-auto custom-scrollbar">
                        {[5, 10, 15, 20, 30, 45, 60].map(val => (
                          <button 
                            key={val}
                            onClick={() => setUpdateInterval(val)}
                            className={cn(
                              "w-full text-left px-4 py-2.5 text-[10px] font-mono uppercase transition-all flex justify-between items-center",
                              updateInterval === val 
                                ? "bg-orange-600/10 text-orange-500 font-black" 
                                : "text-neutral-500 hover:bg-neutral-800 hover:text-neutral-300"
                            )}
                          >
                            {val} минут
                            {updateInterval === val && <div className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-pulse" />}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="text-[8px] text-neutral-600 mt-2 italic uppercase">Автоматическое обновление каждые {updateInterval} мин</p>
                  </div>
                </div>
              </Section>

              <Section title="Параметры Субъекта">
                <div className="space-y-6">
                  {/* Пол */}
                  <div>
                    <Label>Пол</Label>
                    <div className="flex gap-2">
                      {(Object.entries(GENDER_LABELS) as [any, string][]).map(([key, label]) => (
                        <button
                          key={key}
                          onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, gender: key } }))}
                          className={cn(
                            "flex-1 p-2 border rounded-lg text-[10px] font-mono uppercase transition-all",
                            scenario.subjectProfile.gender === key 
                              ? "bg-orange-600 border-orange-500 text-white" 
                              : "bg-neutral-900 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Возраст */}
                  <div>
                    <Label>Возрастная категория</Label>
                    <select 
                      value={scenario.subjectProfile.ageRange}
                      onChange={(e) => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, ageRange: e.target.value as any } }))}
                      className="w-full p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg text-neutral-100 text-[11px] font-mono outline-none appearance-none"
                    >
                      {(Object.entries(AGE_LABELS) as [any, string][]).map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                      ))}
                    </select>
                  </div>

                  {/* Здоровье */}
                  <div>
                    <Label>Состояние здоровья</Label>
                    <div className="grid grid-cols-1 gap-2">
                       {(Object.entries(HEALTH_LABELS) as [any, string][]).map(([key, label]) => (
                        <button
                          key={key}
                          onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, health: key } }))}
                          className={cn(
                            "p-2 border rounded-lg text-[10px] font-mono uppercase transition-all text-left flex justify-between items-center",
                            scenario.subjectProfile.health === key 
                              ? "bg-orange-600/10 border-orange-600 text-orange-500" 
                              : "bg-neutral-900/40 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                          )}
                        >
                          {label}
                          {scenario.subjectProfile.health === key && <div className="w-1 h-1 rounded-full bg-orange-500" />}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Роль (Условно) */}
                  {['adult_18_28', 'adult_28_36', 'adult_37_49', 'adult_50_64', 'elderly_65'].includes(scenario.subjectProfile.ageRange) && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}>
                      <Label>Дополнительная характеристика</Label>
                      <div className="grid grid-cols-2 gap-2">
                        {(Object.entries(ROLE_LABELS) as [any, string][]).map(([key, label]) => (
                          <button
                            key={key}
                            onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, role: key } }))}
                            className={cn(
                              "p-2 border rounded-lg text-[9px] font-mono uppercase transition-all",
                              scenario.subjectProfile.role === key 
                                ? "bg-orange-600/10 border-orange-600 text-orange-500" 
                                : "bg-neutral-900 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  )}

                  {/* Местность - теперь автоматически */}
                  <div className="relative">
                    <Label>Топографический анализ</Label>
                    <div className={cn(
                      "p-3 border rounded-lg font-mono text-[11px] flex justify-between items-center transition-all",
                      isScanning ? "bg-blue-600/10 border-blue-600/50" : "bg-neutral-900/30 border-neutral-800"
                    )}>
                      <div className="flex items-center gap-2">
                        <Mountain className={cn("w-4 h-4", isScanning ? "text-blue-400 animate-pulse" : "text-neutral-500")} />
                        <span className={cn(isScanning ? "text-blue-400" : "text-neutral-300")}>
                           {isScanning ? "АНАЛИЗ ПРЕГРАД И ВОДОЕМОВ..." : TERRAIN_LABELS[scenario.terrainType]}
                        </span>
                      </div>
                      {!isScanning && <div className="text-[9px] px-1.5 py-0.5 bg-neutral-800 text-neutral-500 rounded uppercase font-bold">AUTO</div>}
                    </div>
                    <p className="text-[8px] text-neutral-600 mt-2 italic uppercase">Модифицированная модель LandSAR: строгий учет водных преград</p>
                  </div>

                  <div>
                    <Label>Время Пропажи (LST)</Label>
                    <div className={cn(
                      "flex items-center gap-3 p-3 border rounded-lg text-neutral-100 transition-colors",
                      elapsedHours > 72 ? "border-red-500/50 bg-red-500/5" : "border-neutral-800 bg-neutral-900/30"
                    )}>
                      <Clock className={cn("w-4 h-4", elapsedHours > 72 ? "text-red-500" : "opacity-50")} />
                      <input 
                        type="datetime-local" 
                        className="bg-transparent text-xs font-mono w-full outline-none"
                        value={new Date(scenario.startTime.getTime() - scenario.startTime.getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                        onChange={(e) => setScenario(s => ({ ...s, startTime: new Date(e.target.value) }))}
                      />
                    </div>
                    {elapsedHours > 72 && (
                      <p className="text-[8px] text-red-500 mt-2 font-bold uppercase animate-pulse">
                        Внимание: Прошло более 72ч. Район поиска может быть экстремально велик.
                      </p>
                    )}
                  </div>

                  <div>
                    <Label>Координаты LKP (LAT, LNG)</Label>
                    <div className="p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg font-mono text-[11px] flex gap-2 items-center">
                      <LocateFixed className="w-4 h-4 opacity-40 shrink-0" />
                      <input 
                        type="text" 
                        className="bg-transparent w-full outline-none text-neutral-100"
                        value={coordInput}
                        onChange={(e) => handleCoordsChange(e.target.value)}
                        placeholder="53.9006, 27.5590"
                      />
                    </div>
                    <p className="text-[8px] text-neutral-600 mt-2 italic uppercase">Долгое нажатие на карте установит точку LKP</p>
                  </div>
                </div>
              </Section>

              <Section title="Индикаторы Вероятности">
                <div className="space-y-2">
                  <ProbabilityItem color="bg-green-600" label="Зеленый: Высокая" />
                  <ProbabilityItem color="bg-orange-600" label="Оранжевый: Средняя" />
                  <ProbabilityItem color="bg-yellow-500" label="Желтый: Умеренная" />
                  <ProbabilityItem color="bg-red-600" label="Красный: Граница района" />
                </div>
              </Section>

              <Section title="Лог Операций">
                <div className="space-y-3">
                  {scenario.logs.slice(0, 10).map((log) => (
                    <div key={log.id} className="flex gap-2 text-[9px] font-mono leading-tight">
                      <span className="text-neutral-600 shrink-0">{log.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      <span className={cn(
                        "font-bold uppercase tracking-tighter",
                        log.type === 'system' ? "text-blue-500" : log.type === 'action' ? "text-orange-500" : "text-neutral-400"
                      )}>[{log.type}]</span>
                      <span className="text-neutral-400">{log.message}</span>
                    </div>
                  ))}
                  {scenario.logs.length === 0 && (
                    <div className="text-[9px] text-neutral-600 italic">Лг пуст...</div>
                  )}
                </div>
              </Section>
            </nav>

            <div className="p-6 border-t border-neutral-800 bg-neutral-900/10 flex gap-3 items-start">
              <div className="w-1.5 h-1.5 rounded-full bg-orange-500 mt-1 animate-pulse" />
              <div className="italic text-[10px] leading-tight font-medium text-neutral-500 uppercase tracking-tighter">
                 ИАС СППАС: Активный мониторинг. Узел LandSAR подключен.
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Основной вид карты */}
      <main className="flex-1 relative flex flex-col bg-[#0c0d10]">
        {/* Индикаторы состояния работы */}
        <AnimatePresence>
          {(isScanning || isCalculating) && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute top-4 left-4 z-[2000] bg-neutral-900/90 border border-neutral-700 p-4 rounded-xl flex items-center gap-4 shadow-2xl backdrop-blur"
            >
              <div className="relative">
                <div className="w-8 h-8 rounded-full border-2 border-orange-500/30"></div>
                <div className="absolute top-0 left-0 w-8 h-8 rounded-full border-2 border-orange-500 border-t-transparent animate-spin"></div>
              </div>
              <div>
                 <h3 className="text-sm font-bold text-neutral-100 uppercase tracking-wider">
                   {isScanning ? 'Сканирование местности' : 'Расчет зоны'}
                 </h3>
                 <div className="text-[10px] text-neutral-400 font-mono">
                   {isScanning ? `Прогресс: ${scanProgress}%` : `Прогресс: ${calcProgress}%`}
                 </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {/* Переключатель шапки для мобильных - Смещение от статус-бара */}
        <div 
          className="absolute left-0 right-0 md:hidden z-[2000] flex justify-between items-start p-4 pointer-events-none"
          style={{ paddingTop: 'calc(env(safe-area-inset-top) + 8px)' }}
        >
          <div className="flex gap-2 pointer-events-auto">
             <button 
              onClick={() => setIsSidebarOpen(true)}
              className="flex items-center justify-center p-3 bg-black/60 backdrop-blur-xl border border-neutral-800 rounded-lg text-neutral-100 shadow-2xl active:scale-95 transition-transform"
             >
                <Settings className="w-5 h-5 text-orange-500" />
             </button>
             <button className="flex items-center justify-center p-3 bg-red-600/80 backdrop-blur-xl border border-red-500 text-white rounded-lg shadow-2xl active:scale-95 transition-transform">
                <AlertTriangle className="w-5 h-5" />
             </button>
          </div>
          <div className="bg-black/60 backdrop-blur-md px-3 py-1.5 border border-neutral-800 rounded-lg flex flex-col justify-center items-end shadow-2xl">
            <h2 className="text-[8px] font-black text-neutral-100 uppercase tracking-tighter leading-none mb-0.5">СПАС</h2>
            <div className="flex items-center gap-1">
              <div className="w-1 h-1 rounded-full bg-green-500 animate-pulse" />
              <span className="text-[6px] text-neutral-500 font-bold uppercase tracking-widest">ОПЕРАТИВНЫЙ МОДУЛЬ</span>
            </div>
          </div>
        </div>

        {/* Оверлей заголовка - Только для десктопа */}
        <div className="hidden md:flex absolute top-0 left-0 right-0 p-8 justify-end items-start pointer-events-none z-[1000] gap-4">
          <div className="flex gap-3 pointer-events-auto">
            <button className="flex items-center gap-2 px-5 py-2.5 bg-orange-600 text-white border border-orange-500 font-mono text-[11px] uppercase font-bold rounded shadow-[0_0_20px_rgba(234,88,12,0.3)]">
              <AlertTriangle className="w-4 h-4" />
              SOS СИГНАЛ
            </button>
          </div>

          <div className="bg-black/60 backdrop-blur-xl p-2.5 border border-neutral-800 rounded-lg pointer-events-auto shadow-2xl text-right">
            <motion.h2 
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              className="text-xl font-bold text-neutral-100 leading-none mb-1 tracking-tight"
            >
              СПАС <span className="text-orange-500 font-light">| ОПЕРАТИВНЫЙ МОНИТОРИНГ</span>
            </motion.h2>
            <div className="flex items-center justify-end gap-3 font-mono text-[8px] opacity-70 uppercase tracking-widest font-bold">
              <div className="flex items-center gap-1.5 text-green-500">
                <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                <span>GPS: АКТИВЕН</span>
              </div>
              <span className="opacity-20 text-neutral-600">|</span>
              <span className="text-neutral-300">ВРЕМЯ В ПОИСКЕ: {Math.floor(elapsedHours)}ч {Math.round((elapsedHours % 1) * 60)}м</span>
            </div>
          </div>
        </div>

        {/* Map */}
        <div className="flex-1 z-0">
          <MapContainer 
            center={scenario.lastKnownPoint ? [scenario.lastKnownPoint.lat, scenario.lastKnownPoint.lng] : [DEFAULT_LKP.lat, DEFAULT_LKP.lng]} 
            zoom={scenario.lastKnownPoint ? 13 : 11} 
            className="h-full w-full bg-[#0c0d10]"
            zoomControl={false}
            attributionControl={false}
          >
            {/* Индикатор сканирования местности */}
            <AnimatePresence>
              {isScanning && (
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[4000] w-80">
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    className="bg-neutral-950/95 backdrop-blur-xl border border-blue-500/50 p-6 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] flex flex-col gap-4"
                  >
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-3">
                        <div className="relative">
                          <Activity className="w-5 h-5 text-blue-400 animate-pulse" />
                          <div className="absolute inset-0 bg-blue-400/20 blur-md animate-ping" />
                        </div>
                        <span className="text-[12px] font-black uppercase text-blue-100 tracking-[0.2em] shadow-sm">АНАЛИЗ ТЕРРИТОРИИ</span>
                      </div>
                      <span className="text-sm font-mono text-blue-400 font-black">{scanProgress}%</span>
                    </div>
                    <div className="w-full h-2 bg-neutral-900 rounded-full overflow-hidden border border-white/5">
                      <motion.div 
                        className="h-full bg-gradient-to-r from-blue-600 to-cyan-400 shadow-[0_0_15px_rgba(59,130,246,0.8)]"
                        animate={{ width: `${scanProgress}%` }}
                      />
                    </div>
                    <div className="space-y-1 text-center">
                      <p className="text-[9px] text-neutral-400 uppercase font-black tracking-widest">Обработка данных OSM (Overpass API)</p>
                      <p className="text-[7px] text-neutral-600 uppercase font-medium tracking-tight">Построение графа пересеченной местности и водных преград</p>
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>

            {/* Прогресс расчета */}
            <AnimatePresence>
              {isCalculating && (
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[3999] w-80">
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    className="bg-black/95 backdrop-blur-2xl border border-orange-500/40 p-6 rounded-2xl shadow-[0_0_80px_rgba(234,88,12,0.3)] flex flex-col items-center gap-5"
                  >
                    <div className="flex justify-between w-full items-center">
                      <div className="flex items-center gap-3">
                        <div className="relative">
                          <Activity className="w-5 h-5 text-orange-500 animate-pulse" />
                          <div className="absolute inset-0 bg-orange-500/20 blur-md animate-ping" />
                        </div>
                        <span className="text-[12px] font-black uppercase text-neutral-100 tracking-[0.2em]">РАСЧЕТ ЗОН LANDSAR</span>
                      </div>
                      <span className="text-sm font-mono text-orange-500 font-extrabold">{calcProgress}%</span>
                    </div>
                    <div className="w-full h-2 bg-neutral-900 rounded-full overflow-hidden border border-white/5">
                      <motion.div 
                        className="h-full bg-gradient-to-r from-orange-600 via-amber-500 to-yellow-400 shadow-[0_0_15px_rgba(234,88,12,0.8)]"
                        initial={{ width: 0 }}
                        animate={{ width: `${calcProgress}%` }}
                        transition={{ duration: 0.4 }}
                      />
                    </div>
                    <div className="space-y-1 text-center">
                      <p className="text-[9px] text-neutral-400 uppercase font-bold tracking-[0.15em]">Искусственный интеллект Dijkstra • Рельеф</p>
                      <p className="text-[7px] text-neutral-600 uppercase font-medium tracking-widest">Профилирование органического контура распространения</p>
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>
            <TileLayer
              attribution={MAP_LAYERS[activeLayerIndex].attribution}
              url={MAP_LAYERS[activeLayerIndex].url}
            />

            {/* Слой визуализации преград */}
            {showTerrainAnalysis && scenario.frictionData && scenario.frictionData.length > 0 && (
              <LayerGroup>
                {(() => {
                  const data = scenario.frictionData;
                  const count = data.length;
                  const gridSize = Math.round(Math.sqrt(count));
                  
                  // Расчет шага сетки в градусах для точной отрисовки Rectangle
                  const minLat = data[0].lat;
                  const maxLat = data[count - 1].lat;
                  const minLng = data[0].lng;
                  const maxLng = data[count - 1].lng;
                  
                  const latStep = (maxLat - minLat) / (gridSize - 1);
                  const lngStep = (maxLng - minLng) / (gridSize - 1);

                  const vStep = Math.max(1, Math.floor(gridSize / 150)); 
                  const elements = [];
                  
                  for (let i = 0; i < gridSize; i += vStep) {
                    for (let j = 0; j < gridSize; j += vStep) {
                      const idx = i * gridSize + j;
                      if (idx >= count) continue;
                      
                      const p = data[idx];
                      if (!p) continue;

                      let color = null;
                      let opacity = 0.5;

                      // АБСОЛЮТНО ЯРКИЕ ЦВЕТА ДЛЯ ПРЕГРАД
                      if (p.friction <= 0.15) {
                        color = '#3b82f6'; // BLUE (Вода)
                        opacity = 0.8;
                      } else if (p.friction < 0.35) {
                        color = '#0ea5e9'; // SKY (Болото)
                        opacity = 0.7;
                      } else if (p.friction < 0.65) {
                        color = '#166534'; // FOREST (Лес)
                        opacity = 0.6;
                      } else if (p.friction > 2.0) {
                        color = '#fbbf24'; // AMBER (Дороги)
                        opacity = 0.4;
                      } else {
                        // Базовое покрытие - прозрачное
                        color = '#525252'; 
                        opacity = 0.05;
                      }
                      
                      if (color && (opacity > 0.1 || color !== '#525252')) {
                        elements.push(
                          <Rectangle 
                            key={`f-cell-${i}-${j}`}
                            bounds={[
                              [p.lat - (latStep * vStep * 0.5), p.lng - (lngStep * vStep * 0.5)],
                              [p.lat + (latStep * vStep * 0.5), p.lng + (lngStep * vStep * 0.5)]
                            ]}
                            pathOptions={{ 
                              stroke: opacity > 0.5,
                              color: color,
                              weight: 0.5,
                              fillColor: color, 
                              fillOpacity: opacity,
                              interactive: false
                            }}
                          />
                        );
                      }
                    }
                  }

                  // 2. Отрисовка точных водных полигонов (поверх сетки)
                  (scenario.waterPolygons || []).forEach((poly, i) => {
                    if (poly.length < 3) return;
                    elements.push(
                      <Polygon 
                        key={`water-poly-${i}`}
                        positions={poly.map(p => [p.lat, p.lng])}
                        pathOptions={{ 
                          fillColor: '#2563eb', 
                          fillOpacity: 0.8, 
                          color: '#1e40af', 
                          weight: 1.5,
                          interactive: false 
                        }}
                      />
                    );
                  });

                  return elements;
                })()}
              </LayerGroup>
            )}
            
            {scenario.lastKnownPoint && <MapTrajectory ct={scenario.lastKnownPoint} clues={scenario.clues} startTime={scenario.startTime} />}
            
            <MapEvents 
              onLongPress={(latlng) => {
                const map = L.DomUtil.get('map');
                if (map) {
                  const containerPoint = L.DomUtil.getPosition(map);
                  // Since we don't have direct access to mouse event here easily via onLongPress prop
                  // I'll modify MapEvents to pass the raw event or use a different strategy
                }
              }}
              onContextMenu={(latlng, x, y) => setContextMenu({ latlng, x, y })}
              onCenterRequest={(map) => {
                if (scenario.lastKnownPoint) {
                  const center = [scenario.lastKnownPoint.lat, scenario.lastKnownPoint.lng] as L.LatLngExpression;
                  map.setView(center, map.getZoom());
                }
              }}
            />

            {scenario.lastKnownPoint && (
              <>
                <OffScreenIndicator 
                  target={scenario.lastKnownPoint} 
                  zones={[zones.p80, zones.p50, zones.p20, zones.edge]} 
                />
                
                {zones.p80.map((ring, i) => (
                  <Polygon 
                    key={`p80-${i}`}
                    positions={ring}
                    pathOptions={{ fillColor: '#16a34a', color: '#16a34a', fillOpacity: 0.35, weight: 1.5 }}
                  />
                ))}
                {zones.p50.map((ring, i) => (
                  <Polygon 
                    key={`p50-${i}`}
                    positions={ring}
                    pathOptions={{ fillColor: '#ea580c', color: '#ea580c', fillOpacity: 0.2, weight: 1.2 }}
                  />
                ))}
                {zones.p20.map((ring, i) => (
                  <Polygon 
                    key={`p20-${i}`}
                    positions={ring}
                    pathOptions={{ fillColor: '#eab308', color: '#eab308', fillOpacity: 0.1, weight: 1, dashArray: '5, 5' }}
                  />
                ))}
                {zones.edge.map((ring, i) => (
                  <Polygon 
                    key={`edge-${i}`}
                    positions={ring}
                    pathOptions={{ fillColor: '#dc2626', color: '#dc2626', fillOpacity: 0.05, weight: 1, dashArray: '2, 10' }}
                  />
                ))}

                <Marker 
                  position={[scenario.lastKnownPoint.lat, scenario.lastKnownPoint.lng]}
                  eventHandlers={{
                    contextmenu: (e) => {
                      setEditingMarker({ type: 'LKP', latlng: e.latlng });
                    }
                  }}
                  icon={L.divIcon({
                    html: `<div class="flex items-center justify-center w-8 h-8 bg-orange-600 rounded-full border-2 border-white shadow-2xl text-lg">👤</div>`,
                    className: 'custom-div-icon',
                    iconSize: [32, 32],
                    iconAnchor: [16, 16]
                  })}
                >
                  <Popup>
                    <div className="font-mono text-[11px] p-2 bg-neutral-900 text-white border-neutral-700">
                      <strong className="text-orange-500 uppercase tracking-tighter">РАЙОН ПОИСКА</strong><br />
                      КООРДИНАТЫ: {scenario.lastKnownPoint.lat.toFixed(4)}, {scenario.lastKnownPoint.lng.toFixed(4)}
                    </div>
                  </Popup>
                </Marker>

                {scenario.clues.map(clue => {
                  const dist = scenario.initialLocation 
                    ? Math.sqrt(
                        Math.pow((clue.location.lat - scenario.initialLocation.lat) * 111.32, 2) + 
                        Math.pow((clue.location.lng - scenario.initialLocation.lng) * (111.32 * Math.cos(scenario.initialLocation.lat * Math.PI / 180)), 2)
                      )
                    : 0;

                  return (
                    <Marker 
                      key={clue.id} 
                      position={[clue.location.lat, clue.location.lng]}
                      eventHandlers={{
                        contextmenu: (e) => {
                          setEditingMarker({ type: 'CLUE', id: clue.id, latlng: e.latlng });
                        }
                      }}
                      icon={L.divIcon({
                        html: `<div class="flex items-center justify-center w-8 h-8 bg-neutral-900 rounded-full border-2 border-orange-500 shadow-xl text-lg">👣</div>`,
                        className: 'custom-div-icon',
                        iconSize: [32, 32],
                        iconAnchor: [16, 16]
                      })}
                    >
                      <Popup>
                        <div className="font-mono text-[11px] p-2 bg-neutral-900 text-white border-neutral-700 w-48">
                          <strong className="text-orange-500 uppercase tracking-tighter">Т СЛЕДЫ</strong><br />
                          ВРЕМЯ: {clue.timestamp.toLocaleString('ru-RU')}<br />
                          ИНФО: {clue.description}<br />
                          УДАЛЕНИЕ: {dist.toFixed(2)} км
                        </div>
                      </Popup>
                    </Marker>
                  );
                })}
              </>
            )}
          </MapContainer>
        </div>

        {/* Editing Marker Menu */}
        <AnimatePresence>
          {editingMarker && (
            <div 
              className="fixed inset-0 z-[3000]" 
              onClick={() => setEditingMarker(null)}
              onContextMenu={(e) => { e.preventDefault(); setEditingMarker(null); }}
            >
              <motion.div 
                initial={{ opacity: 0, scale: 0.9, y: -10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: -10 }}
                style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }}
                className="absolute bg-[#0c0d10] border border-neutral-800 rounded-lg shadow-2xl overflow-hidden min-w-[200px] pointer-events-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-3 py-2 border-b border-neutral-800 bg-black/40">
                  <span className="text-[9px] font-black uppercase tracking-widest text-neutral-500">
                    Управление: {editingMarker.type === 'LKP' ? 'ЦТ ПОИСКА' : 'СЛЕД'}
                  </span>
                </div>
                <button 
                  onClick={() => {
                    if (editingMarker.type === 'LKP') {
                      setLkpModal({ latlng: editingMarker.latlng });
                    } else {
                      setClueModal({ latlng: editingMarker.latlng, editClueId: editingMarker.id });
                    }
                    setEditingMarker(null);
                  }}
                  className="w-full text-left px-4 py-3 text-[10px] uppercase font-bold text-neutral-100 hover:bg-orange-600/10 hover:text-orange-500 transition-all flex items-center gap-2"
                >
                  <Settings className="w-3.5 h-3.5" />
                  Редактировать
                </button>
                <button 
                  onClick={() => {
                    if (editingMarker.type === 'LKP') {
                      setScenario(s => ({ ...s, lastKnownPoint: null }));
                    } else {
                      setScenario(s => ({
                        ...s,
                        clues: s.clues.filter(c => c.id !== editingMarker.id)
                      }));
                    }
                    setEditingMarker(null);
                  }}
                  className="w-full text-left px-4 py-3 text-[10px] uppercase font-bold text-red-500 hover:bg-red-500/10 transition-all border-t border-neutral-900 flex items-center gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Удалить
                </button>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* LKP Settings Modal */}
        <AnimatePresence>
          {lkpModal && (
            <div className="fixed inset-0 z-[4000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 20 }}
                className="bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl w-full max-w-md overflow-hidden"
              >
                <div className="p-4 border-b border-neutral-800 bg-black/40 flex justify-between items-center">
                  <h3 className="text-xs font-black uppercase tracking-widest text-orange-500">Настройки ЦТ Поиска</h3>
                  <button onClick={() => setLkpModal(null)} className="text-neutral-500 hover:text-white">✕</button>
                </div>
                <div className="p-6 space-y-6 max-h-[80vh] overflow-y-auto custom-scrollbar">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label>Дата Пропажи</Label>
                      <input 
                        id="lkp-date"
                        type="date"
                        defaultValue={scenario.startTime.toISOString().split('T')[0]}
                        className="w-full p-2.5 bg-black/40 border border-neutral-800 rounded-lg text-xs text-neutral-200 outline-none focus:border-orange-500/50 transition-all font-mono"
                      />
                    </div>
                    <div>
                      <Label>Время Пропажи</Label>
                      <input 
                        id="lkp-time"
                        type="time"
                        defaultValue={scenario.startTime.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                        className="w-full p-2.5 bg-black/40 border border-neutral-800 rounded-lg text-xs text-neutral-200 outline-none focus:border-orange-500/50 transition-all font-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-4">
                    {/* Пол */}
                    <div>
                      <Label>Пол</Label>
                      <div className="flex gap-2">
                        {Object.entries(GENDER_LABELS).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, gender: key as any } }))}
                            className={cn(
                              "flex-1 p-2 border rounded-lg text-[10px] font-mono uppercase transition-all",
                              scenario.subjectProfile.gender === key 
                                ? "bg-orange-600 border-orange-500 text-white" 
                                : "bg-neutral-900 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Возраст */}
                    <div>
                      <Label>Возрастная категория</Label>
                      <select 
                        value={scenario.subjectProfile.ageRange}
                        onChange={(e) => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, ageRange: e.target.value as any } }))}
                        className="w-full p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg text-neutral-100 text-[11px] font-mono outline-none"
                      >
                        {Object.entries(AGE_LABELS).map(([key, label]) => (
                          <option key={key} value={key}>{label}</option>
                        ))}
                      </select>
                    </div>

                    {/* Здоровье */}
                    <div>
                      <Label>Состояние здоровья</Label>
                      <div className="grid grid-cols-1 gap-2">
                         {Object.entries(HEALTH_LABELS).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, health: key as any } }))}
                            className={cn(
                              "p-2 border rounded-lg text-[10px] font-mono uppercase transition-all text-left flex justify-between items-center",
                              scenario.subjectProfile.health === key 
                                ? "bg-orange-600/10 border-orange-600 text-orange-500" 
                                : "bg-neutral-900/40 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                            )}
                          >
                            {label}
                            {scenario.subjectProfile.health === key && <div className="w-1 h-1 rounded-full bg-orange-500" />}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Доп Характеристика */}
                    <div>
                      <Label>Дополнительная характеристика</Label>
                      <div className="grid grid-cols-2 gap-2">
                        {Object.entries(ROLE_LABELS).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setScenario(s => ({ ...s, subjectProfile: { ...s.subjectProfile, role: key as any } }))}
                            className={cn(
                              "p-2 border rounded-lg text-[9px] font-mono uppercase transition-all",
                              scenario.subjectProfile.role === key 
                                ? "bg-orange-600/10 border-orange-600 text-orange-500" 
                                : "bg-neutral-900 border-neutral-800 text-neutral-500 hover:border-neutral-700"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <Label>Рельеф Местности (Авто)</Label>
                      <div className="p-3 border border-neutral-800 bg-neutral-900/30 rounded-lg text-neutral-400 text-[10px] uppercase font-bold flex items-center gap-2">
                        <Mountain className="w-4 h-4 opacity-50" />
                        {TERRAIN_LABELS[scenario.terrainType]}
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-3 pt-2">
                    <button 
                      onClick={() => setLkpModal(null)}
                      className="flex-1 px-4 py-3 bg-neutral-800 text-neutral-400 text-[10px] font-bold uppercase rounded-lg hover:bg-neutral-700 transition-all font-mono"
                    >
                      Отмена
                    </button>
                    <button 
                      onClick={() => {
                        const dateVal = (document.getElementById('lkp-date') as HTMLInputElement).value;
                        const timeVal = (document.getElementById('lkp-time') as HTMLInputElement).value;
                        const timestamp = new Date(`${dateVal}T${timeVal}`);
                        
                        setScenario(s => ({
                          ...s,
                          startTime: isNaN(timestamp.getTime()) ? s.startTime : timestamp
                        }));
                        addLog('Обновлены параметры ЦТ Поиска');
                        setLkpModal(null);
                      }}
                      className="flex-1 px-4 py-3 bg-orange-600 text-white text-[10px] font-bold uppercase rounded-lg hover:bg-orange-500 transition-all shadow-[0_0_20px_rgba(234,88,12,0.3)] font-mono"
                    >
                      Подтвердить
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {contextMenu && (
            <div 
              className="fixed inset-0 z-[3000]" 
              onClick={() => setContextMenu(null)}
              onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }}
            >
              <motion.div 
                initial={{ opacity: 0, scale: 0.9, y: -10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: -10 }}
                style={{ left: contextMenu.x, top: contextMenu.y }}
                className="absolute bg-[#0c0d10] border border-neutral-800 rounded-lg shadow-2xl overflow-hidden min-w-[160px] pointer-events-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-3 py-2 border-b border-neutral-800 bg-black/40">
                  <span className="text-[9px] font-black uppercase tracking-widest text-neutral-500">Меню Точки</span>
                </div>
                <button 
                  onClick={() => {
                    setScenario(s => ({ 
                      ...s, 
                      lastKnownPoint: contextMenu.latlng,
                      initialLocation: contextMenu.latlng,
                      lastKnownPointSetAt: new Date()
                    }));
                    addLog(`Установлен ЦТ Поиска: ${contextMenu.latlng.lat.toFixed(4)}, ${contextMenu.latlng.lat.toFixed(4)}`);
                    setLkpModal({ latlng: contextMenu.latlng });
                    setContextMenu(null);
                  }}
                  className="w-full text-left px-4 py-3 text-[10px] uppercase font-bold text-neutral-100 hover:bg-orange-600/10 hover:text-orange-500 transition-all flex items-center gap-2"
                >
                  <User className="w-3.5 h-3.5" />
                  ЦТ Поиска
                </button>
                <button 
                  onClick={() => {
                    setClueModal({ latlng: contextMenu.latlng });
                    setContextMenu(null);
                  }}
                  className="w-full text-left px-4 py-3 text-[10px] uppercase font-bold text-neutral-100 hover:bg-orange-600/10 hover:text-orange-500 transition-all border-t border-neutral-900 flex items-center gap-2"
                >
                  <Navigation className="w-3.5 h-3.5 rotate-180" />
                  Т Следы
                </button>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Clue Modal */}
        <AnimatePresence>
          {clueModal && (
            <div className="fixed inset-0 z-[4000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <motion.div 
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 20 }}
                className="bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden"
              >
                <div className="p-4 border-b border-neutral-800 bg-black/40 flex justify-between items-center">
                  <h3 className="text-xs font-black uppercase tracking-widest text-orange-500">Добавить След</h3>
                  <button onClick={() => setClueModal(null)} className="text-neutral-500 hover:text-white">✕</button>
                </div>
                <div className="p-6 space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label>Дата</Label>
                      <input 
                        id="clue-date"
                        type="date"
                        defaultValue={(clueModal.editClueId ? scenario.clues.find(c => c.id === clueModal.editClueId)?.timestamp : new Date()).toISOString().split('T')[0]}
                        className="w-full p-2.5 bg-black/40 border border-neutral-800 rounded-lg text-xs text-neutral-200 outline-none focus:border-orange-500/50 transition-all font-mono"
                      />
                    </div>
                    <div>
                      <Label>Время</Label>
                      <input 
                        id="clue-time"
                        type="time"
                        defaultValue={(clueModal.editClueId ? scenario.clues.find(c => c.id === clueModal.editClueId)?.timestamp : new Date()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                        className="w-full p-2.5 bg-black/40 border border-neutral-800 rounded-lg text-xs text-neutral-200 outline-none focus:border-orange-500/50 transition-all font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <Label>Описание Объекта</Label>
                    <textarea 
                      id="clue-desc"
                      autoFocus
                      defaultValue={clueModal.editClueId ? scenario.clues.find(c => c.id === clueModal.editClueId)?.description : ''}
                      placeholder="Напр: След обуви 42 размера, залом веток..."
                      className="w-full h-24 p-3 bg-black/40 border border-neutral-800 rounded-lg text-xs text-neutral-200 outline-none focus:border-orange-500/50 transition-all resize-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button 
                      onClick={() => setClueModal(null)}
                      className="flex-1 px-4 py-3 bg-neutral-800 text-neutral-400 text-[10px] font-bold uppercase rounded-lg hover:bg-neutral-700 transition-all"
                    >
                      Отмена
                    </button>
                    <button 
                      onClick={() => {
                        const dateVal = (document.getElementById('clue-date') as HTMLInputElement).value;
                        const timeVal = (document.getElementById('clue-time') as HTMLInputElement).value;
                        const desc = (document.getElementById('clue-desc') as HTMLTextAreaElement).value;
                        
                        if (!desc.trim()) return;
                        
                        const timestamp = new Date(`${dateVal}T${timeVal}`);
                        const finalTimestamp = isNaN(timestamp.getTime()) ? new Date() : timestamp;

                        setScenario(s => {
                          if (clueModal.editClueId) {
                            addLog(`Отредактирован след: ${desc}`);
                            return {
                              ...s,
                              clues: s.clues.map(c => c.id === clueModal.editClueId ? {
                                ...c,
                                timestamp: finalTimestamp,
                                description: desc
                              } : c)
                            };
                          }
                          addLog(`Добавлен новый след: ${desc}`);
                          return {
                            ...s,
                            clues: [
                              ...s.clues,
                              {
                                id: `clue-${Date.now()}`,
                                location: clueModal.latlng,
                                timestamp: finalTimestamp,
                                description: desc
                              }
                            ]
                          };
                        });
                        setClueModal(null);
                      }}
                      className="flex-1 px-4 py-3 bg-orange-600 text-white text-[10px] font-bold uppercase rounded-lg hover:bg-orange-500 transition-all shadow-[0_0_20px_rgba(234,88,12,0.3)]"
                    >
                      {clueModal.editClueId ? 'Обновить' : 'Сохранить'}
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Нижние информационные панели */}
        <div 
          className="absolute left-4 right-4 md:left-8 md:right-8 flex flex-col md:flex-row justify-between items-end gap-4 pointer-events-none z-[1000]"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 3.5rem)' }}
        >
          <motion.div 
            initial={false}
            animate={{ height: isTelemetryCollapsed ? '48px' : 'auto' }}
            className="bg-black/80 backdrop-blur-md p-4 md:p-6 w-full md:w-[450px] border border-neutral-800 rounded-xl shadow-2xl pointer-events-auto overflow-hidden relative"
          >
             <div className={cn("flex items-center justify-between", isTelemetryCollapsed ? "h-full mb-0" : "mb-4 md:mb-6")}>
               <h3 className="text-[10px] md:text-[11px] font-bold text-neutral-500 uppercase tracking-widest flex items-center gap-2">
                 <Activity className="w-4 h-4 text-orange-500" />
                 ТЕЛЕМЕТРИЯ LANDSAR
               </h3>
               <div className="flex items-center gap-2">
                 <span className="text-[8px] md:text-[9px] font-mono p-1 px-2 bg-orange-600/10 text-orange-500 border border-orange-600/30 rounded uppercase">Прямой эфир</span>
                  {isCalculating && (
                    <span className="ml-2 text-[8px] md:text-[9px] font-mono p-1 px-2 bg-orange-600 text-white animate-pulse rounded border border-orange-500">
                      АНАЛИЗ: {calcProgress}%
                    </span>
                  )}
                 <button 
                   onClick={() => setIsTelemetryCollapsed(!isTelemetryCollapsed)}
                   className="p-1 text-neutral-500 hover:text-white transition-colors"
                 >
                   <ChevronRight className={cn("w-4 h-4 transition-transform", !isTelemetryCollapsed ? "rotate-90" : "-rotate-90")} />
                 </button>
               </div>
             </div>

             <AnimatePresence>
               {!isTelemetryCollapsed && (
                 <motion.div
                   initial={{ opacity: 0 }}
                   animate={{ opacity: 1 }}
                   exit={{ opacity: 0 }}
                 >
                   <div className="grid grid-cols-2 gap-x-4 md:gap-x-8 gap-y-4 md:gap-y-6">
                      <DataField 
                        label="ВЕРОЯТНОСТЬ (POA)" 
                        value={`${metrics.poa.toFixed(1)}%`} 
                        highlight="text-orange-500" 
                        hint="Вероятность нахождения субъекта в данной зоне (Probability of Area)"
                      />
                      <DataField 
                        label="СЕКТОР ПОИСКА" 
                        value={metrics.sector} 
                        hint="Уникальный идентификатор поискового квадрата на основе координат"
                      />
                      <DataField 
                        label="РАДИУС (ЭФФ.)" 
                        value={`${metrics.avgRadius.toFixed(2)} км`} 
                        hint="Среднее расстояние, которое мог преодолеть субъект с учетом ландшафта"
                      />
                      <DataField 
                        label="СКОРОСТЬ (СР.)" 
                        value={`${metrics.effectiveSpeed.toFixed(1)} км/ч`} 
                        hint="Расчетная скорость движения с поправкой на тип местности и профиль"
                      />
                   </div>
                   
                   <div className="mt-4 md:mt-8 pt-4 md:pt-6 border-t border-neutral-800 flex items-center justify-between font-mono text-[9px] md:text-[10px]">
                    <div className="mt-4 pt-4 border-t border-neutral-800/50">
                      <h4 className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                        <Mountain className="w-3 h-3 text-blue-400" />
                        Топо-Анализ
                      </h4>
                      <div className="grid grid-cols-2 gap-2 text-[9px] font-mono">
                        <div className="text-neutral-500 group relative">
                          СОПРОТИВЛЕНИЕ: <span className="text-blue-400 cursor-help">{metrics.avgFriction.toFixed(2)}</span>
                          <div className="absolute top-0 left-0 -translate-y-full mb-2 w-32 p-1 bg-neutral-900 border border-neutral-800 rounded text-[8px] text-neutral-400 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                            Коэффициент сопротивления ландшафта (0.1 - лес, 1.8 - дороги)
                          </div>
                        </div>
                        <div className="text-neutral-500 group relative">
                          РЕЖИМ: <span className="text-neutral-300 cursor-help">АВТО</span>
                          <div className="absolute top-0 left-0 -translate-y-full mb-2 w-32 p-1 bg-neutral-900 border border-neutral-800 rounded text-[8px] text-neutral-400 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                            Автоматический режим GIS-анализа
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="text-neutral-500 uppercase tracking-wide group relative">
                      ID ОПЕРАЦИИ: <span className="cursor-help">{metrics.sector}</span>
                      <div className="absolute bottom-full left-0 mb-1 w-32 p-1 bg-neutral-900 border border-neutral-800 rounded text-[8px] text-neutral-400 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                        Идентификатор текущей поисковой операции
                      </div>
                    </div>
                    <div className="text-neutral-400 group relative">
                      ВРЕМЯ РАСЧЕТА: <span className="cursor-help">{currentTime.toLocaleTimeString('ru-RU')}</span>
                      <div className="absolute bottom-full right-0 mb-1 w-32 p-1 bg-neutral-900 border border-neutral-800 rounded text-[8px] text-neutral-400 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                        Текущее время, на которое рассчитаны зоны поиска
                      </div>
                    </div>
                   </div>
                 </motion.div>
               )}
             </AnimatePresence>
          </motion.div>

          {/* Панель быстрых инструментов - Адаптация под Home Indicator */}
          <div 
            className="flex w-full md:w-auto md:flex-col gap-3 pointer-events-auto pr-4"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
             <div className="relative flex-1 md:flex-none">
               <ToolButton 
                active={isLayersMenuOpen || activeLayerIndex !== 0} 
                icon={MapIcon} 
                label="КАРТА" 
                onClick={() => setIsLayersMenuOpen(!isLayersMenuOpen)}
                className="w-full md:w-24"
               />
               <AnimatePresence>
                 {isLayersMenuOpen && (
                   <motion.div 
                     initial={{ opacity: 0, scale: 0.95, y: 10 }}
                     animate={{ opacity: 1, scale: 1, y: 0 }}
                     exit={{ opacity: 0, scale: 0.95, y: 10 }}
                     className="absolute bottom-full left-0 md:left-auto md:right-full md:bottom-0 md:mr-3 mb-2 md:mb-0 w-56 bg-black/95 backdrop-blur-2xl border border-neutral-800 rounded-xl overflow-hidden shadow-[0_0_50px_rgba(0,0,0,0.9)] z-[1100]"
                   >
                     <div className="p-4 border-b border-neutral-800 bg-neutral-900/50">
                       <span className="text-[10px] font-black uppercase tracking-[0.2em] text-orange-500">Подложка ГИС</span>
                     </div>
                     <div className="max-h-64 overflow-y-auto custom-scrollbar">
                       {MAP_LAYERS.map((layer, idx) => (
                         <button
                           key={layer.id}
                           onClick={() => {
                             setActiveLayerIndex(idx);
                             setIsLayersMenuOpen(false);
                           }}
                           className={cn(
                             "w-full text-left px-5 py-4 text-[10px] uppercase font-black tracking-widest transition-all outline-none flex justify-between items-center group",
                             activeLayerIndex === idx 
                              ? "text-orange-500 bg-orange-500/10" 
                              : "text-neutral-500 hover:text-white hover:bg-neutral-800"
                           )}
                         >
                           {layer.label}
                           {activeLayerIndex === idx && <div className="w-1.5 h-1.5 rounded-full bg-orange-500" />}
                         </button>
                       ))}
                     </div>
                   </motion.div>
                 )}
               </AnimatePresence>
             </div>
             <ToolButton 
              icon={Download} 
              label="ЭКСПОРТ" 
              onClick={exportToKMZ}
              className="flex-1 md:w-24"
             />
          </div>
        </div>

        {/* Глобальный статус футера - Скрыт на мобильных для экономии места или адаптирован */}
        <footer 
          className="h-10 absolute bottom-0 left-0 right-0 border-t border-neutral-800 bg-[#050608] z-30 flex items-center justify-between px-4 md:px-6 text-[8px] md:text-[10px] text-neutral-500 uppercase tracking-wider font-bold"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)', height: 'calc(2.5rem + env(safe-area-inset-bottom))' }}
        >
          <div className="flex gap-3 md:gap-6">
            <span>ОПЕР: Альфа_01</span>
            <span className="hidden sm:inline">УЗЕЛ: S24_ТАКТИКА_У</span>
          </div>
          <div className="flex items-center gap-2 md:gap-4">
            <div className="flex gap-1">
              <span className="w-0.5 md:w-1 h-3 bg-green-500/30"></span>
              <span className="w-0.5 md:w-1 h-3 bg-green-500/50"></span>
              <span className="w-0.5 md:w-1 h-3 bg-green-500 animate-pulse"></span>
            </div>
            <span className="truncate max-w-[120px] md:max-w-none">Система Стабильна | STATUS_OK</span>
          </div>
        </footer>
      </main>
      
      {/* Оверлей закрытия боковой панели для мобильных */}
      {isSidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[2999] md:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
    </div>
  );
}

function Section({ title, children }: { title: string, children: ReactNode }) {
  return (
    <div className="p-6 border-b border-neutral-800/50">
      <h3 className="text-[11px] font-bold text-neutral-500 uppercase tracking-widest mb-4">
        {title}
      </h3>
      {children}
    </div>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <div className="text-[10px] uppercase tracking-widest text-neutral-500 mb-2 font-bold">{children}</div>;
}

function ProbabilityItem({ color, label, border, colorName }: { color: string, label: string, border?: boolean, colorName?: string }) {
  return (
    <div className="flex items-center gap-3 group cursor-help bg-neutral-900/20 p-2 rounded border border-transparent hover:border-neutral-800 transition-colors">
      <div className={cn("w-2 h-2 rounded-full shrink-0", color, border && `border ${colorName}`)} />
      <span className="text-[10px] font-mono uppercase font-bold tracking-tight text-neutral-400 group-hover:text-neutral-100 transition-colors">{label}</span>
    </div>
  );
}

function DataField({ label, value, highlight, hint }: { label: string, value: string, highlight?: string, hint?: string }) {
  return (
    <div className="group relative">
      <div className="text-[10px] text-neutral-500 uppercase tracking-wider mb-1 font-bold flex items-center gap-1.5">
        {label}
        {hint && (
          <div className="w-3 h-3 rounded-full border border-neutral-700 text-[8px] flex items-center justify-center text-neutral-600 cursor-help group-hover:border-neutral-500 group-hover:text-neutral-400 transition-colors">
            ?
          </div>
        )}
      </div>
      <div className={cn("text-2xl font-mono text-neutral-100 leading-none", highlight)}>{value}</div>
      {hint && (
        <div className="absolute top-0 left-0 -translate-y-full mb-2 w-48 p-2 bg-neutral-900 border border-neutral-800 rounded shadow-xl text-[9px] text-neutral-400 leading-tight opacity-0 group-hover:opacity-100 pointer-events-none transition-all z-50">
          {hint}
        </div>
      )}
    </div>
  );
}

function ToolButton({ active, icon: Icon, label, onClick, className }: { active?: boolean, icon: any, label: string, onClick?: () => void, className?: string }) {
  return (
    <button 
      onClick={onClick}
      className={cn(
      "px-3 py-2 border rounded font-mono text-[10px] uppercase font-bold transition-all flex flex-col items-center gap-1.5 backdrop-blur-sm",
      active 
        ? "bg-orange-600 text-white border-orange-500 shadow-[0_0_15px_rgba(234,88,12,0.2)]" 
        : "bg-neutral-900/80 text-neutral-400 border-neutral-700 hover:bg-neutral-800 hover:text-neutral-200",
      className
    )}>
      <Icon className="w-4 h-4" />
      <span>{label}</span>
    </button>
  );
}
