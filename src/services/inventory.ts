import { db } from '../db';
import type { Car } from '../types';

let carCache: Car[] | null = null;

export function cachedCars(): Car[] {
  if (carCache === null) carCache = db.cars.all();
  return carCache;
}

export function invalidateCarCache(): void {
  carCache = null;
}