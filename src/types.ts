/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export type Gender = "male" | "female";
export type AgeRange = "child_u6" | "child_6_12" | "teen_12_18" | "adult_18_28" | "adult_28_36" | "adult_37_49" | "adult_50_64" | "elderly_65";
export type HealthStatus = "healthy" | "injured" | "disabled";
export type AdditionalRole = "none" | "hiker" | "hunter" | "fisherman";
export type TerrainType = "forest" | "field" | "urban" | "mountain" | "mixed";

export interface SubjectProfileData {
  gender: Gender;
  ageRange: AgeRange;
  health: HealthStatus;
  role: AdditionalRole;
}

export interface TerrainFeature {
  type: "forest" | "water" | "urban" | "road";
  coordinates: LatLng[];
}

export interface Clue {
  id: string;
  location: LatLng;
  timestamp: Date;
  description: string;
}

export interface LogEntry {
  id: string;
  timestamp: Date;
  message: string;
  type: 'system' | 'user' | 'action';
}

export interface SearchScenario {
  id: string;
  name: string;
  startTime: Date;
  initialLocation?: LatLng | null;
  subjectProfile: SubjectProfileData;
  terrainType: TerrainType;
  lastKnownPoint?: LatLng | null;
  lastKnownPointSetAt?: Date | null;
  clues: Clue[];
  logs: LogEntry[];
  frictionData?: { lat: number; lng: number; friction: number }[];
  waterPolygons?: LatLng[][];
  isochrones?: {
    p80: LatLng[];
    p50: LatLng[];
    p20: LatLng[];
    edge: LatLng[];
  };
}

export interface MotionParameters {
  speed: number; // km/h
  wanderingFactor: number; // 0 to 1
  terrainComplexity: number; // 0 to 1
}

export interface DistributionCell {
  lat: number;
  lng: number;
  probability: number;
}
