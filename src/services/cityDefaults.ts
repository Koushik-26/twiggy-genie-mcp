export interface CityDefaultLocation {
  city: "Bengaluru" | "Chennai" | "Delhi" | "Hyderabad" | "Mumbai" | "Pune";
  lat: number;
  lng: number;
  address: string;
}

export const CITY_DEFAULTS: Record<string, CityDefaultLocation> = {
  bengaluru: {
    city: "Bengaluru",
    lat: 12.96801,
    lng: 77.5871,
    address: "Bengaluru (default city center)",
  },
  chennai: {
    city: "Chennai",
    lat: 13.06893,
    lng: 80.27467,
    address: "Chennai (default city center)",
  },
  delhi: {
    city: "Delhi",
    lat: 28.62248,
    lng: 77.21457,
    address: "Delhi (default city center)",
  },
  hyderabad: {
    city: "Hyderabad",
    lat: 17.38923,
    lng: 78.48036,
    address: "Hyderabad (default city center)",
  },
  mumbai: {
    city: "Mumbai",
    lat: 19.05897,
    lng: 72.87822,
    address: "Mumbai (default city center)",
  },
  pune: {
    city: "Pune",
    lat: 18.51159,
    lng: 73.87447,
    address: "Pune (default city center)",
  },
};

export const SUPPORTED_CITIES = Object.values(CITY_DEFAULTS).map((c) => c.city);

export function resolveCityDefault(cityInput: string): CityDefaultLocation | null {
  const key = cityInput.trim().toLowerCase();
  return CITY_DEFAULTS[key] ?? null;
}
