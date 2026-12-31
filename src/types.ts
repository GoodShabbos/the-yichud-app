export interface Point { lat: number; lng: number }
export interface Details { address: string; notes: string }
/** What everybody sees: only the middle of a wide area. endsAt uses this device's own clock. */
export interface Area extends Point { id: string; endsAt: number; shomrim: number; rev: number }
/** Exact details, held only by the person asking, Shomrim who accepted, and anyone with the link. */
export interface Dot extends Point, Details { id: string; hasPhoto: boolean; endsAt: number }
export interface MyDot extends Dot { code: string; untilRemoved: boolean }
export interface Shmira { id: string; removed: boolean; dot: Dot | null }
export interface Helper { id: string; name: string }
export interface Pin extends Point { id: string; exact: boolean; shomrim: number }

export interface MapView {
  setMe(p: Point): void;
  setPins(pins: Pin[]): void;
  goTo(p: Point, zoom?: number): void;
  view(): { center: Point; zoom: number };
  destroy(): void;
}

export interface Backend {
  /** Calls back with every active area, now and on each change. */
  subscribe(onAreas: (areas: Area[]) => void, onOnline: (ok: boolean) => void): void;
  mine(): Promise<MyDot | null>;
  place(p: Point, minutes: number | null, details: Details, photo: string | null): Promise<MyDot>;
  remove(): Promise<void>;
  /** Who has accepted this device's request. */
  helpers(): Promise<Helper[]>;
  /** A reason also reports them and stops them accepting this person's requests. */
  removeHelper(id: string, reason: string | null): Promise<void>;
  accept(id: string, name: string): Promise<void>;
  leave(id: string): Promise<void>;
  shmiras(): Promise<Shmira[]>;
  openLink(code: string): Promise<Dot | null>;
  /** Base64 JPEG, or null if there is none or this device may not see it. */
  photo(id: string, code?: string): Promise<string | null>;
  /** Stops showing this poster's requests on this device. A reason also reports the request. */
  block(id: string, reason: string | null): Promise<void>;
  savePush?(sub: PushSubscription): Promise<void>;
}
