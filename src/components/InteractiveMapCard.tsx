import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  ExternalLink,
  LocateFixed,
  MapPin,
  Maximize2,
  Navigation,
  Phone,
  Route,
  Search,
  Star,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { MapPayloadUI, PlaceResultCardUI } from '../types/ultron';

interface InteractiveMapCardProps {
  mapPayload: MapPayloadUI;
  onLocationResolved?: (
    coords: { latitude: number; longitude: number; label?: string },
    refinedQuery?: string,
  ) => void;
  onAskFollowUp?: (prompt: string) => void;
}

function latLngToWorldPixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const scale = 256 * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function worldPixelToLatLng(x: number, y: number, zoom: number): { latitude: number; longitude: number } {
  const scale = 256 * Math.pow(2, zoom);
  const longitude = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const latitude = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {
    latitude: Math.max(-85, Math.min(85, latitude)),
    longitude: ((longitude + 540) % 360) - 180,
  };
}

export const InteractiveMapCard: React.FC<InteractiveMapCardProps> = ({
  mapPayload,
  onLocationResolved,
  onAskFollowUp,
}) => {
  const [center, setCenter] = useState<{ latitude: number; longitude: number }>(mapPayload.center);
  const [zoom, setZoom] = useState<number>(
    Math.max(3, Math.min(18, Math.round(mapPayload.zoom || 13))),
  );
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(
    mapPayload.places[0]?.id ?? null,
  );
  const [geoStatus, setGeoStatus] = useState<
    'idle' | 'requesting' | 'granted' | 'denied' | 'unavailable'
  >('idle');
  const [geoMessage, setGeoMessage] = useState<string | null>(null);
  const [manualCityInput, setManualCityInput] = useState<string>('');
  const [isSearchingManual, setIsSearchingManual] = useState(false);
  const [livePayload, setLivePayload] = useState<MapPayloadUI>(mapPayload);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 290,
  });
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    startCenterPx: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    setLivePayload(mapPayload);
    setCenter(mapPayload.center);
    setZoom(Math.max(3, Math.min(18, Math.round(mapPayload.zoom || 13))));
    setSelectedPlaceId(mapPayload.places[0]?.id ?? null);
  }, [mapPayload]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 80 && rect.height > 80) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  const fitToResults = useCallback(() => {
    const points: Array<{ latitude: number; longitude: number }> = [];
    for (const p of livePayload.places) {
      points.push(p.coordinates);
    }
    if (livePayload.route) {
      points.push(livePayload.route.originCoordinates);
      points.push(livePayload.route.destinationCoordinates);
    }
    if (points.length === 0) {
      setCenter(livePayload.center);
      setZoom(Math.max(3, Math.min(18, Math.round(livePayload.zoom || 13))));
      return;
    }
    if (points.length === 1) {
      setCenter(points[0]);
      setZoom(14);
      return;
    }
    let minLat = 90;
    let maxLat = -90;
    let minLng = 180;
    let maxLng = -180;
    for (const pt of points) {
      if (pt.latitude < minLat) minLat = pt.latitude;
      if (pt.latitude > maxLat) maxLat = pt.latitude;
      if (pt.longitude < minLng) minLng = pt.longitude;
      if (pt.longitude > maxLng) maxLng = pt.longitude;
    }
    const midLat = (minLat + maxLat) / 2;
    const midLng = (minLng + maxLng) / 2;
    const maxSpan = Math.max(Math.abs(maxLat - minLat), Math.abs(maxLng - minLng));
    const computedZoom =
      maxSpan > 15
        ? 5
        : maxSpan > 5
          ? 7
          : maxSpan > 1.8
            ? 9
            : maxSpan > 0.45
              ? 11
              : maxSpan > 0.12
                ? 13
                : 14;
    setCenter({ latitude: midLat, longitude: midLng });
    setZoom(computedZoom);
  }, [livePayload]);

  const handleRequestBrowserGeolocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('unavailable');
      setGeoMessage('Browser geolocation is unavailable. Enter a city or neighborhood below.');
      return;
    }
    setGeoStatus('requesting');
    setGeoMessage('Requesting device location permission…');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = {
          latitude: Number(pos.coords.latitude.toFixed(5)),
          longitude: Number(pos.coords.longitude.toFixed(5)),
          label: 'Your current location',
        };
        setGeoStatus('granted');
        setGeoMessage(
          `Centered on your location (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)})`,
        );
        setCenter({ latitude: coords.latitude, longitude: coords.longitude });
        onLocationResolved?.(coords, livePayload.query);

        // Refresh place results around the user's granted coordinates
        try {
          const res = await fetch('/api/maps/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              query: livePayload.query || 'places near me',
              userLocation: coords,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { mapPayload?: MapPayloadUI };
            if (data.mapPayload) {
              setLivePayload(data.mapPayload);
              setCenter(data.mapPayload.center);
              setZoom(data.mapPayload.zoom || 13);
              setSelectedPlaceId(data.mapPayload.places[0]?.id ?? null);
            }
          }
        } catch {
          // Keep current view if refresh fails
        }
      },
      (err) => {
        setGeoStatus('denied');
        const reason =
          err.code === 1
            ? 'Location permission was declined. Type a city or neighborhood below to search without sharing GPS.'
            : 'Could not determine device location in time. Enter a city or address below.';
        setGeoMessage(reason);
      },
      {
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 120_000,
      },
    );
  };

  const handleManualCitySearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const city = manualCityInput.trim();
    if (!city || isSearchingManual) return;
    setIsSearchingManual(true);
    try {
      const baseQuery = (livePayload.query || 'places')
        .replace(/\bnear\s+me\b/gi, '')
        .replace(/\bnearby\b/gi, '')
        .trim();
      const combinedQuery = baseQuery ? `${baseQuery} in ${city}` : city;
      const res = await fetch('/api/maps/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: combinedQuery }),
      });
      if (res.ok) {
        const data = (await res.json()) as { mapPayload?: MapPayloadUI };
        if (data.mapPayload) {
          setLivePayload(data.mapPayload);
          setCenter(data.mapPayload.center);
          setZoom(data.mapPayload.zoom || 13);
          setSelectedPlaceId(data.mapPayload.places[0]?.id ?? null);
          setGeoMessage(`Showing results for ${city}`);
        }
      }
    } catch {
      setGeoMessage('Unable to search that location right now. Please try another city.');
    } finally {
      setIsSearchingManual(false);
    }
  };

  // Compute visible OpenStreetMap 256x256 tiles covering the viewport
  const tileLayout = useMemo(() => {
    const centerPx = latLngToWorldPixel(center.latitude, center.longitude, zoom);
    const halfW = viewportSize.width / 2;
    const halfH = viewportSize.height / 2;
    const minTileX = Math.floor((centerPx.x - halfW) / 256);
    const maxTileX = Math.floor((centerPx.x + halfW) / 256);
    const minTileY = Math.floor((centerPx.y - halfH) / 256);
    const maxTileY = Math.floor((centerPx.y + halfH) / 256);
    const maxTileIndex = Math.pow(2, zoom);

    const tiles: Array<{
      key: string;
      url: string;
      left: number;
      top: number;
    }> = [];

    for (let tx = minTileX; tx <= maxTileX; tx++) {
      for (let ty = minTileY; ty <= maxTileY; ty++) {
        if (ty < 0 || ty >= maxTileIndex) continue;
        const wrappedX = ((tx % maxTileIndex) + maxTileIndex) % maxTileIndex;
        const left = tx * 256 - (centerPx.x - halfW);
        const top = ty * 256 - (centerPx.y - halfH);
        tiles.push({
          key: `${zoom}-${wrappedX}-${ty}-${tx}`,
          url: `https://tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`,
          left,
          top,
        });
      }
    }

    const projectPoint = (coords: { latitude: number; longitude: number }) => {
      const ptPx = latLngToWorldPixel(coords.latitude, coords.longitude, zoom);
      return {
        x: ptPx.x - (centerPx.x - halfW),
        y: ptPx.y - (centerPx.y - halfH),
      };
    };

    return { tiles, projectPoint, centerPx };
  }, [center.latitude, center.longitude, zoom, viewportSize.width, viewportSize.height]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startCenterPx: tileLayout.centerPx,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || !st.dragging) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    const nextCenter = worldPixelToLatLng(
      st.startCenterPx.x - dx,
      st.startCenterPx.y - dy,
      zoom,
    );
    setCenter(nextCenter);
  };

  const handlePointerUp = () => {
    if (dragStateRef.current) {
      dragStateRef.current.dragging = false;
    }
  };

  const handleSelectPlace = (place: PlaceResultCardUI) => {
    setSelectedPlaceId(place.id);
    setCenter(place.coordinates);
    if (zoom < 13) setZoom(14);
  };

  const selectedPlace =
    livePayload.places.find((p) => p.id === selectedPlaceId) ?? livePayload.places[0] ?? null;

  return (
    <div
      className="my-3.5 rounded-2xl border border-white/12 bg-[#0d111a]/95 overflow-hidden shadow-xl"
      data-testid="ultron-interactive-map-card"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-white/10 bg-white/[0.02]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
            <Compass className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                ULTRON Location Intelligence
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/10 text-slate-300">
                {livePayload.provider === 'google_maps'
                  ? 'Google Maps Platform'
                  : 'OpenStreetMap + Verified Atlas'}
              </span>
            </div>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              {livePayload.locationLabel
                ? `Exploring ${livePayload.locationLabel}`
                : livePayload.query}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleRequestBrowserGeolocation}
            disabled={geoStatus === 'requesting'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-400/30 transition-colors cursor-pointer disabled:opacity-50"
            title="Center map and rank results using your device location"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            <span>{geoStatus === 'requesting' ? 'Locating…' : 'Use My Location'}</span>
          </button>

          <a
            href={livePayload.externalGoogleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/12 transition-colors"
          >
            <span>Open in Google Maps</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {/* Location Permission / Manual City Search Banner */}
      {(livePayload.requiresUserLocationPrompt ||
        geoStatus === 'denied' ||
        geoStatus === 'unavailable' ||
        Boolean(livePayload.note) ||
        Boolean(geoMessage)) && (
        <div className="px-4 py-2.5 bg-amber-500/10 border-b border-amber-400/20 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-amber-200/95">
            {geoMessage ||
              livePayload.note ||
              'Share your location or type a city/neighborhood to refine nearby results.'}
          </p>
          <form onSubmit={handleManualCitySearch} className="flex items-center gap-1.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={manualCityInput}
                onChange={(e) => setManualCityInput(e.target.value)}
                placeholder="Enter city or area (e.g., Connaught Place, Jaipur)…"
                className="pl-8 pr-2.5 py-1 rounded-lg bg-black/40 border border-white/15 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/50 w-56 sm:w-64"
              />
            </div>
            <button
              type="submit"
              disabled={!manualCityInput.trim() || isSearchingManual}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/30 transition-colors cursor-pointer disabled:opacity-40"
            >
              {isSearchingManual ? 'Searching…' : 'Search Area'}
            </button>
          </form>
        </div>
      )}

      {/* Interactive Map Canvas Viewport */}
      <div
        ref={viewportRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative w-full h-[285px] bg-[#111827] overflow-hidden select-none cursor-grab active:cursor-grabbing"
      >
        {/* Subtle Vector Coordinate Grid Fallback Layer */}
        <div
          className="absolute inset-0 opacity-25 pointer-events-none"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(148,163,184,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.18) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />

        {/* OpenStreetMap Raster Tile Layer */}
        {tileLayout.tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.url}
            alt=""
            draggable={false}
            loading="lazy"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.opacity = '0';
            }}
            className="absolute w-[256px] h-[256px] max-w-none pointer-events-none transition-opacity duration-200"
            style={{
              left: `${Math.round(tile.left)}px`,
              top: `${Math.round(tile.top)}px`,
              filter: 'brightness(0.88) contrast(1.06) saturate(0.95)',
            }}
          />
        ))}

        {/* Route Polyline or Geodesic Straight-Line SVG Overlay */}
        {livePayload.route && (
          <svg className="absolute inset-0 w-full h-full pointer-events-none">
            {(() => {
              const isVerifiedRoute =
                livePayload.route.provenance === 'verified_provider_route' &&
                Array.isArray(livePayload.route.geometryCoordinates) &&
                livePayload.route.geometryCoordinates.length >= 2;
              const p1 = tileLayout.projectPoint(livePayload.route.originCoordinates);
              const p2 = tileLayout.projectPoint(livePayload.route.destinationCoordinates);

              if (isVerifiedRoute && livePayload.route.geometryCoordinates) {
                const pointsAttr = livePayload.route.geometryCoordinates
                  .map((coord) => {
                    const pt = tileLayout.projectPoint(coord);
                    return `${Math.round(pt.x)},${Math.round(pt.y)}`;
                  })
                  .join(' ');
                return (
                  <>
                    <polyline
                      fill="none"
                      points={pointsAttr}
                      stroke="rgba(16, 185, 129, 0.35)"
                      strokeWidth={9}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <polyline
                      fill="none"
                      points={pointsAttr}
                      stroke="#10b981"
                      strokeWidth={4}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle
                      cx={p1.x}
                      cy={p1.y}
                      r={6}
                      fill="#10b981"
                      stroke="#0f172a"
                      strokeWidth={2}
                    />
                    <circle
                      cx={p2.x}
                      cy={p2.y}
                      r={6}
                      fill="#3b82f6"
                      stroke="#0f172a"
                      strokeWidth={2}
                    />
                  </>
                );
              }

              // Geodesic straight-line estimate (explicitly dashed amber line, NOT a road route)
              return (
                <>
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="rgba(245, 158, 11, 0.25)"
                    strokeWidth={7}
                    strokeLinecap="round"
                  />
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="#f59e0b"
                    strokeWidth={2.5}
                    strokeDasharray="6 6"
                    strokeLinecap="round"
                  />
                  <circle
                    cx={p1.x}
                    cy={p1.y}
                    r={6}
                    fill="#f59e0b"
                    stroke="#0f172a"
                    strokeWidth={2}
                  />
                  <circle
                    cx={p2.x}
                    cy={p2.y}
                    r={6}
                    fill="#3b82f6"
                    stroke="#0f172a"
                    strokeWidth={2}
                  />
                </>
              );
            })()}
          </svg>
        )}

        {/* Synchronized Numbered Place Markers */}
        {livePayload.places.map((place) => {
          const pos = tileLayout.projectPoint(place.coordinates);
          if (
            pos.x < -40 ||
            pos.x > viewportSize.width + 40 ||
            pos.y < -40 ||
            pos.y > viewportSize.height + 40
          ) {
            return null;
          }
          const isSelected = place.id === selectedPlace?.id;
          return (
            <button
              key={place.id}
              type="button"
              onClick={() => handleSelectPlace(place)}
              style={{
                left: `${Math.round(pos.x)}px`,
                top: `${Math.round(pos.y)}px`,
              }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5 px-2 py-1 rounded-lg font-semibold text-xs shadow-lg transition-all cursor-pointer ${
                isSelected
                  ? 'z-30 bg-emerald-500 text-slate-950 ring-4 ring-emerald-400/40 scale-110'
                  : 'z-20 bg-slate-900/95 text-white border border-white/25 hover:bg-emerald-500/90 hover:text-slate-950'
              }`}
              title={`${place.markerNumber}. ${place.name}`}
            >
              <span className="inline-flex items-center justify-center w-4 h-4 rounded bg-black/25 text-[11px] font-bold">
                {place.markerNumber}
              </span>
              <span className="max-w-[120px] truncate hidden sm:inline">{place.name}</span>
            </button>
          );
        })}

        {/* Floating Map Zoom & Fit Controls */}
        <div className="absolute right-3 top-3 z-30 flex flex-col gap-1.5 bg-slate-950/85 backdrop-blur-md p-1.5 rounded-xl border border-white/15 shadow-lg">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(18, z + 1))}
            className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(3, z - 1))}
            className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={fitToResults}
            className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
            title="Fit all markers in view"
            aria-label="Fit all markers in view"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Selected Place Floating Mini-Popup */}
        {selectedPlace && (
          <div className="absolute left-3 bottom-3 z-30 max-w-[300px] sm:max-w-[340px] bg-slate-950/90 backdrop-blur-md px-3 py-2 rounded-xl border border-emerald-400/30 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-300 truncate">
                #{selectedPlace.markerNumber} · {selectedPlace.name}
              </span>
              {selectedPlace.distanceLabel && (
                <span className="text-[11px] text-slate-300 shrink-0">
                  {selectedPlace.distanceLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 truncate mt-0.5">
              {selectedPlace.formattedAddress}
            </p>
          </div>
        )}

        {/* Mandatory Map Data Attribution */}
        <div className="absolute right-2.5 bottom-2 z-30 px-2 py-0.5 rounded bg-slate-950/80 text-[10px] text-slate-300 border border-white/10">
          {livePayload.attribution || '© OpenStreetMap contributors'}
        </div>
      </div>

      {/* Route Summary Banner (distinguishing verified road route vs. straight-line geodesic estimate) */}
      {livePayload.route && (
        <div className="px-4 py-3 bg-emerald-500/[0.08] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
              <Route className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-white">
                  {livePayload.route.originLabel} → {livePayload.route.destinationLabel}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-medium capitalize">
                  {livePayload.route.travelMode}
                </span>
                {livePayload.route.provenance === 'verified_provider_route' ? (
                  <span
                    className="text-[10.5px] px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/30 text-emerald-200 font-medium"
                    data-testid="route-provenance-badge"
                  >
                    Verified Road Route
                  </span>
                ) : (
                  <span
                    className="text-[10.5px] px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/30 text-amber-200 font-medium"
                    data-testid="route-provenance-badge"
                  >
                    Straight-Line Geodesic Estimate (No Road Route Computed)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-300 mt-0.5 flex-wrap">
                <span className="font-semibold text-emerald-300">
                  {livePayload.route.distanceLabel}
                </span>
                <span>•</span>
                <span className="font-semibold text-sky-300">
                  {livePayload.route.provenance === 'verified_provider_route' &&
                  livePayload.route.durationMinutes !== null
                    ? livePayload.route.durationLabel
                    : 'Road travel time requires routing provider'}
                </span>
              </div>
              {livePayload.route.notice && (
                <p className="text-[11px] text-amber-200/90 mt-1">
                  {livePayload.route.notice}
                </p>
              )}
            </div>
          </div>

          <a
            href={livePayload.route.googleMapsDirectionsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/30 transition-colors shrink-0"
          >
            <Navigation className="w-3.5 h-3.5" />
            <span>Open directions in Google Maps</span>
          </a>
        </div>
      )}

      {/* Synchronized Place Result Cards Grid */}
      {livePayload.places.length > 0 && (
        <div className="p-3.5 border-t border-white/10 bg-black/25">
          <div className="flex items-center justify-between mb-2.5 px-0.5">
            <span className="text-xs font-semibold text-slate-300">
              Verified Places ({livePayload.places.length})
            </span>
            <span className="text-[11px] text-slate-400">
              Click any card to focus its marker on the map
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {livePayload.places.map((place) => {
              const isSelected = place.id === selectedPlace?.id;
              return (
                <div
                  key={place.id}
                  onClick={() => handleSelectPlace(place)}
                  className={`p-3 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-500/[0.11] border-emerald-400/45 shadow-md'
                      : 'bg-white/[0.03] hover:bg-white/[0.06] border-white/10'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-xs font-bold shrink-0 ${
                          isSelected
                            ? 'bg-emerald-400 text-slate-950'
                            : 'bg-white/10 text-slate-200'
                        }`}
                      >
                        {place.markerNumber}
                      </span>
                      <h4 className="text-xs font-semibold text-white truncate">
                        {place.name}
                      </h4>
                    </div>

                    {typeof place.rating === 'number' && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-[11px] font-medium text-amber-300 shrink-0">
                        <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                        {place.rating.toFixed(1)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap mt-1.5 text-[11px] text-slate-300">
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-200">
                      {place.category}
                    </span>
                    {place.distanceLabel && (
                      <span className="text-emerald-300 font-medium">{place.distanceLabel}</span>
                    )}
                    {typeof place.openNow === 'boolean' && (
                      <span
                        className={
                          place.openNow ? 'text-emerald-400 font-medium' : 'text-rose-400'
                        }
                      >
                        {place.openNow ? 'Open now' : 'Closed'}
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-400 mt-1.5 line-clamp-2 flex items-start gap-1">
                    <MapPin className="w-3 h-3 text-slate-500 shrink-0 mt-0.5" />
                    <span>{place.formattedAddress}</span>
                  </p>

                  {place.summary && (
                    <p className="text-[11px] text-slate-300/90 mt-1.5 line-clamp-2">
                      {place.summary}
                    </p>
                  )}

                  <div
                    className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-white/10"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-2">
                      <a
                        href={place.directionsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300 hover:text-emerald-200"
                      >
                        <Navigation className="w-3 h-3" />
                        <span>Directions</span>
                      </a>
                      <a
                        href={place.googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>View Map</span>
                      </a>
                      {place.phoneNumber && (
                        <a
                          href={`tel:${place.phoneNumber}`}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                        >
                          <Phone className="w-3 h-3" />
                          <span>{place.phoneNumber}</span>
                        </a>
                      )}
                    </div>

                    {onAskFollowUp && (
                      <button
                        type="button"
                        onClick={() =>
                          onAskFollowUp(
                            `Tell me more about ${place.name} (${place.category}) at ${place.formattedAddress}, including visitor tips, best hours, and nearby landmarks.`,
                          )
                        }
                        className="text-[11px] font-medium text-sky-300 hover:text-sky-200 cursor-pointer"
                      >
                        Ask ULTRON →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
