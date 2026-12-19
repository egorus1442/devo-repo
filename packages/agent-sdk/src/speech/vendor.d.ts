// У audio-type нет собственных типов: используем только определение формата по первым байтам.
declare module 'audio-type' {
  export default function audioType(buf: Uint8Array): string | undefined;
}
