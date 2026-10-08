import { db } from '../db';
import type { Car } from '../types';

let carCache: Car[] | null = null;

export async function cachedCars(): Promise<Car[]> {
  if (carCache === null) carCache = await db.cars.all();
  return carCache;
}

export function invalidateCarCache(): void {
  carCache = null;
}