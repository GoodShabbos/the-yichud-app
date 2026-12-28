export interface Point { lat: number; lng: number }
/** endsAt uses this device's own clock, worked out from the seconds the server says are left. */
export interface Details { address: string; notes: string }
export interface Dot extends Point, Details { id: string; code: string; hasPhoto: boolean; endsAt: number }
export interface MyDot extends Dot { untilRemoved: boolean }

export interface MapView {
  setMe(p: Point): void;
  setDots(dots: Dot[]): void;
  goTo(p: Point, zoom?: number): void;
  view(): { center: Point; zoom: number };
  destroy(): void;
}

export interface Backend {
  /** Calls back with every active dot, now and on each change. */
  subscribe(onDots: (dots: Dot[]) => void, onOnline: (ok: boolean) => void): void;
  mine(): Promise<MyDot | null>;
  place(p: Point, minutes: number | null, details: Details, photo: string | null): Promise<MyDot>;
  /** Base64 JPEG, or null if there is none. */
  photo(id: string): Promise<string | null>;
  remove(): Promise<void>;
  /** Stops showing this poster's dots on this device. A reason also reports the request. */
  block(id: string, reason: string | null): Promise<void>;
}
