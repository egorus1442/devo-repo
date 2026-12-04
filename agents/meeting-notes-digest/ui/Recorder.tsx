import { Button } from '@office/office-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDuration, MAX_RECORDING_SEC, pickRecordingType, recordingName } from './state';

type Phase = { name: 'idle' } | { name: 'recording' } | { name: 'error'; message: string };

function describeError(err: unknown): string {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Нет доступа к микрофону. Разрешите его в браузере или загрузите файл с диктофона.';
  }
  if (name === 'NotFoundError') return 'Микрофон не найден. Подключите его или загрузите файл с диктофона.';
  return 'Не удалось начать запись. Загрузите файл с диктофона.';
}

/** Запись голоса с микрофона: по остановке готовый файл `recording-N.webm|m4a` уходит в общий список файлов. */
export function Recorder({ disabled, nextIndex, onRecorded }: { disabled?: boolean; nextIndex: number; onRecorded: (file: File) => void }) {
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const tick = useRef<ReturnType<typeof setInterval>>();

  const release = useCallback(() => {
    clearInterval(tick.current);
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    recorder.current = null;
  }, []);

  // Закрытие экрана посреди записи освобождает микрофон.
  useEffect(() => release, [release]);

  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setPhase({ name: 'error', message: 'Этот браузер не умеет записывать звук. Загрузите файл с диктофона.' });
      return;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = media;
      const type = pickRecordingType((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(media, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      const index = nextIndex;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        const mime = rec.mimeType || type || 'audio/webm';
        release();
        setPhase({ name: 'idle' });
        if (chunks.length > 0) onRecorded(new File(chunks, recordingName(index, mime), { type: mime }));
      };
      rec.onerror = () => {
        release();
        setPhase({ name: 'error', message: 'Запись прервалась. Попробуйте ещё раз или загрузите файл.' });
      };
      recorder.current = rec;
      rec.start(1000);
      setSeconds(0);
      setPhase({ name: 'recording' });
      const startedAt = Date.now();
      tick.current = setInterval(() => {
        const elapsed = (Date.now() - startedAt) / 1000;
        setSeconds(elapsed);
        if (elapsed >= MAX_RECORDING_SEC) stop();
      }, 500);
    } catch (err) {
      release();
      setPhase({ name: 'error', message: describeError(err) });
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        {phase.name === 'recording' ? (
          <>
            <Button type="button" variant="danger" size="sm" onClick={stop}>
              Стоп
            </Button>
            <span className="flex items-center gap-2 text-sm tabular-nums text-ink">
              <span className="h-2 w-2 animate-pulse rounded-full bg-status-failed" aria-hidden />
              Идёт запись {formatDuration(seconds)}
            </span>
          </>
        ) : (
          <Button type="button" variant="pill" size="sm" disabled={disabled} onClick={() => void start()}>
            Записать
          </Button>
        )}
      </div>
      {phase.name === 'error' && <p className="text-xs text-status-failed">{phase.message}</p>}
    </div>
  );
}
