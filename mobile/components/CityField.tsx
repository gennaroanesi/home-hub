// A city text box with suggestions, the phone's twin of the web's
// CityAutocomplete (components/city-autocomplete.tsx): typing searches
// OpenStreetMap's Nominatim, picking a result hands back the city, country,
// coordinates and IANA timezone (lib/timezone.ts). Typing after a pick
// means the coordinates no longer match, so the form should drop them
// (onChangeText fires; onSelect only on a pick).

import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextStyle } from "react-native";
import { guessTimezone } from "../../lib/timezone";

export interface CityPick {
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string | null;
}

/** The coordinates / timezone half of a location (null = unknown). */
export interface Geo {
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
}

export const NO_GEO: Geo = { latitude: null, longitude: null, timezone: null };

/** The Geo stored on a location JSON (a trip destination, a leg end, a reservation). */
export function geoOf(loc: unknown): Geo {
  const l = (loc ?? {}) as Record<string, unknown>;
  return {
    latitude: typeof l.latitude === "number" ? l.latitude : null,
    longitude: typeof l.longitude === "number" ? l.longitude : null,
    timezone: typeof l.timezone === "string" ? l.timezone : null,
  };
}

interface NominatimResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  address?: { city?: string; town?: string; village?: string; municipality?: string; country?: string };
}

export function CityField({
  value,
  onChangeText,
  onSelect,
  placeholder = "Start typing a city…",
  style,
  editable = true,
}: {
  value: string;
  onChangeText: (v: string) => void;
  onSelect: (pick: CityPick) => void;
  placeholder?: string;
  style?: StyleProp<TextStyle>;
  editable?: boolean;
}) {
  const [results, setResults] = useState<NominatimResult[]>([]);
  const [loading, setLoading] = useState(false);
  // Search only while the person types, not when the form fills the value in.
  const typing = useRef(false);

  useEffect(() => {
    if (!typing.current || value.trim().length < 3) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const q = new URLSearchParams({ q: value, format: "json", addressdetails: "1", limit: "5", featuretype: "city" });
        const res = await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { "Accept-Language": "en" } });
        const data = (await res.json()) as NominatimResult[];
        if (!cancelled) setResults(Array.isArray(data) ? data : []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value]);

  function pick(r: NominatimResult) {
    const a = r.address ?? {};
    const city = a.city || a.town || a.village || a.municipality || r.display_name.split(",")[0];
    const latitude = parseFloat(r.lat);
    const longitude = parseFloat(r.lon);
    typing.current = false;
    setResults([]);
    onChangeText(city);
    onSelect({ city, country: a.country ?? "", latitude, longitude, timezone: guessTimezone(latitude, longitude) });
  }

  return (
    <View>
      <View>
        <TextInput
          style={style}
          value={value}
          onChangeText={(v) => {
            typing.current = true;
            onChangeText(v);
          }}
          placeholder={placeholder}
          placeholderTextColor="#888"
          autoCorrect={false}
          editable={editable}
        />
        {loading && <ActivityIndicator size="small" style={s.spinner} />}
      </View>
      {results.length > 0 && (
        <View style={s.list}>
          {results.map((r) => (
            <Pressable key={r.place_id} onPress={() => pick(r)} style={({ pressed }) => [s.row, pressed && { opacity: 0.5 }]}>
              <Text style={s.rowText} numberOfLines={2}>
                {r.display_name}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  spinner: { position: "absolute", right: 10, top: 0, bottom: 0 },
  list: { marginTop: 4, borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 8, backgroundColor: "#fff", overflow: "hidden" },
  row: { paddingVertical: 10, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e5e7eb" },
  rowText: { fontSize: 14, color: "#111" },
});
