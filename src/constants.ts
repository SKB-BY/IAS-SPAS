/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AgeRange, Gender, HealthStatus, AdditionalRole } from "./types";

export const AGE_LABELS: Record<AgeRange, string> = {
  child_u6: "Ребенок до 6 лет",
  child_6_12: "Ребенок от 6 до 12 лет",
  teen_12_18: "Подросток до 18 лет",
  adult_18_28: "Возраст от 18 до 28 лет",
  adult_28_36: "Возраст от 28 до 36 лет",
  adult_37_49: "Возраст от 37 до 49 лет",
  adult_50_64: "Возраст от 50 до 64 лет",
  elderly_65: "Возраст от 65 лет (Пожилой)",
};

export const GENDER_LABELS: Record<Gender, string> = {
  male: "Мужчина",
  female: "Женщина",
};

export const HEALTH_LABELS: Record<HealthStatus, string> = {
  healthy: "Здоров(а)",
  injured: "Травмирован(а)",
  disabled: "Инвалид",
};

export const ROLE_LABELS: Record<AdditionalRole, string> = {
  none: "Обычный",
  hiker: "Опытный турист",
  hunter: "Охотник",
  fisherman: "Рыболов",
};

export const BASE_SPEEDS: Record<AgeRange, number> = {
  child_u6: 0.5,
  child_6_12: 1.5,
  teen_12_18: 3.0,
  adult_18_28: 4.0,
  adult_28_36: 3.8,
  adult_37_49: 3.3,
  adult_50_64: 2.5,
  elderly_65: 1.2,
};

// Статистические радиусы удаления (км) на основе ISRID
// [50% вероятности, 75% вероятности, 95% вероятности]
export const STAT_RADII: Record<AgeRange, [number, number, number]> = {
  child_u6: [0.8, 1.6, 4.0],
  child_6_12: [1.5, 3.2, 8.0],
  teen_12_18: [3.0, 7.5, 15.0],
  adult_18_28: [5.0, 12.0, 25.0],
  adult_28_36: [4.5, 10.0, 22.0],
  adult_37_49: [3.5, 8.0, 18.0],
  adult_50_64: [2.0, 5.0, 12.0],
  elderly_65: [1.2, 2.5, 6.5],
};

export const HEALTH_MODIFIERS: Record<HealthStatus, number> = {
  healthy: 1.0,
  injured: 0.3,
  disabled: 0.2,
};

export const ROLE_MODIFIERS: Record<AdditionalRole, number> = {
  none: 1.0,
  hiker: 1.4,
  hunter: 1.2,
  fisherman: 1.1,
};

export const TERRAIN_LABELS: Record<any, string> = {
  forest: "Густой лес / Заросли",
  field: "Открытое поле / Равнина",
  urban: "Населенный пункт",
  mountain: "Горная местность / Рельеф",
  mixed: "Смешанный ландшафт",
};

export const TERRAIN_MODIFIERS: Record<any, number> = {
  forest: 0.6,
  field: 1.2,
  urban: 0.8,
  mountain: 0.4,
  mixed: 0.9,
};

export const MAP_LAYERS = [
  { 
    id: 'topo', 
    label: '1. Спутник + Рельеф', 
    url: 'https://mt0.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    attribution: '&copy; Google Maps'
  },
  { 
    id: 'esri-topo', 
    label: '2. Топография (ESRI)', 
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri'
  },
  { 
    id: 'osm', 
    label: '3. Карта (OSM)', 
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors'
  },
  { 
    id: 'cyclosm', 
    label: '4. Рельеф ПСР (CyclOSM)', 
    url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    attribution: '&copy; CyclOSM &copy; OpenStreetMap'
  },
  { 
    id: 'otm', 
    label: '5. OpenTopoMap', 
    url: 'https://tile.openmaps.fr/opentopomap/{z}/{x}/{y}.png',
    attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap'
  },
];

export const DEFAULT_LKP = { lat: 53.9006, lng: 27.5590 }; // Minsk, Belarus
