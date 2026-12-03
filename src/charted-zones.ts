import { emptyLayer, slugify } from './geometry.js'
import type { AtlasState, MapLayer } from './types.js'

const MAX_ZONES = 20

/** Saved plans are add-only and contain no claim that the player is there. */
export function addChartedZones(atlas: AtlasState, raw: unknown,
  build: (base: MapLayer, draft: Record<string, unknown>) => MapLayer): AtlasState {
  if (!Array.isArray(raw)) throw new Error('mapPatch.localZones: expected an array')
  if (!raw.length) return atlas
  const saved = atlas.chartedZones ?? []
  if (raw.length + saved.length > MAX_ZONES) throw new Error('mapPatch.localZones: at most 20 saved local plans')
  const ids = new Set([...saved.map(z => z.id), atlas.maps.local.id])
  const zones = raw.map((value): MapLayer => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local zone')
    const {id, name, tiles, roads} = value
    if (typeof id !== 'string' || !id || slugify(id, '') !== id || typeof name !== 'string' || !name.trim() ||
        !Array.isArray(tiles) || !tiles.length || tiles.length > 40 || (roads !== undefined && (!Array.isArray(roads) || roads.length > 100)) ||
        Object.keys(value).some(k => !['id','name','tiles','roads'].includes(k))) throw new Error('Invalid local zone: provide id, name, tiles and roads only')
    if (ids.has(id)) throw new Error(`Local zone ${id} is already charted; reuse it`)
    ids.add(id)
    if (tiles.some(t => Array.isArray(t?.pins) && t.pins.some((p: {isPlayer?: boolean; is_player?: boolean} | null) => p?.isPlayer || p?.is_player))) {
      throw new Error('A charted local zone cannot place the player')
    }
    const zone = build(emptyLayer('local'), {id,name,tiles, ...(roads === undefined ? {} : {roads})})
    const connected = new Set([zone.tiles[0].id])
    const links = new Map<string, string[]>()
    for (const {from, to} of zone.roads) {
      links.set(from,[...(links.get(from) ?? []),to]); links.set(to,[...(links.get(to) ?? []),from])
    }
    for (const tile of connected) for (const target of links.get(tile) ?? []) connected.add(target)
    if (connected.size !== zone.tiles.length) throw new Error(`Local zone ${id} must connect all tiles with routes`)
    return {...zone, currentTileId:null, tiles:zone.tiles.map(t => ({...t, status:t.status === 'locked' || t.status === 'rumored' ? t.status : 'unexplored', basis:'charted'})),
      roads:zone.roads.map(r => ({...r,basis:'charted'}))}
  })
  return {...atlas,chartedZones:[...saved,...zones]}
}

export function archiveLocalZone(previous: MapLayer, zones: MapLayer[]): MapLayer[] {
  if (!previous.tiles.length) return zones
  const inactive: MapLayer = {...previous,currentTileId:null,tiles:previous.tiles.map(t => ({...t,
    status:t.status === 'current' ? 'visited' : t.status, pins:t.pins.filter(p => !p.isPlayer)}))}
  return [inactive,...zones.filter(z => z.id !== previous.id)].slice(0,MAX_ZONES)
}

/** Load the actual saved layout before applying a move, rather than redrawing it. */
export function chooseLocalZone(atlas: AtlasState, patch: unknown): AtlasState {
  if (!patch || typeof patch !== 'object' || !('id' in patch) || patch.id === atlas.maps.local.id) return atlas
  const saved = atlas.chartedZones ?? []
  const zone = saved.find(z => z.id === patch.id)
  if (!zone) return atlas
  const previous = atlas.maps.local
  return {...atlas, maps:{...atlas.maps,local:zone},chartedZones:archiveLocalZone(previous,saved.filter(z => z !== zone))}
}

export function localZoneIndex(atlas: AtlasState) {
  return atlas.chartedZones?.map(z => ({id:z.id,name:z.name,tiles:z.tiles.map(t => ({id:t.id,name:t.name,floor:t.floor}))})) ?? []
}
