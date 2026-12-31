import type { Backend } from './types';

const key = import.meta.env.VITE_PUSH_PUBLIC_KEY as string | undefined;
const supported = !!key && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Whether it's worth offering the button: not once they've said yes or no. */
export const canAskPush = (backend?: Backend) => supported && !!backend?.savePush && Notification.permission === 'default';

/** Must be called from a tap the first time, because browsers insist on it. */
export async function turnOnPush(backend: Backend): Promise<boolean> {
  if (!supported || !backend.savePush || (await Notification.requestPermission()) !== 'granted') return false;
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  await backend.savePush(await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  return true;
}
/** Keeps the saved address for notifications up to date for people who already said yes. */
export function renewPush(backend: Backend) {
  if (supported && Notification.permission === 'granted') void turnOnPush(backend).catch(() => {});
}
