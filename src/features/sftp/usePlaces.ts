import { useEffect, useState } from "react";
import { api } from "@/lib/ipc";
import type { Place } from "@/types";

let cache: Place[] | null = null;

export function usePlaces(): Place[] {
  const [places, setPlaces] = useState<Place[]>(cache ?? []);
  useEffect(() => {
    if (cache) return;
    api
      .fsPlaces()
      .then((p) => {
        cache = p;
        setPlaces(p);
      })
      .catch(() => {});
  }, []);
  return places;
}
