// Opening the microphone, and saying clearly why it didn't work.
import { isIOS } from './platform';

export function getMic(): Promise<MediaStreamTrack> {
  if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(Object.assign(new Error('insecure'), { name: 'NotSupportedError' }));
  return navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false })
    .then((stream) => stream.getAudioTracks()[0]);
}

export function micErrorText(e: DOMException): string {
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError')
    return isIOS
      ? 'Microphone access is blocked. On iPhone: Settings → Safari → Microphone → Allow, or tap "aA" in the address bar → Website Settings → Microphone.'
      : 'Microphone access is blocked. Click the lock or tune icon next to the address, set Microphone to Allow, then try again.';
  if (e?.name === 'NotFoundError') return 'No microphone was found. Plug one in or check your sound settings.';
  if (e?.name === 'NotReadableError') return 'Your microphone is busy in another app. Close that app and try again.';
  if (e?.name === 'NotSupportedError') return 'This browser cannot use the microphone here. Talky needs HTTPS and a modern browser.';
  return `Could not start the microphone (${e?.name || 'unknown error'}).`;
}
