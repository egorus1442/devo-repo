import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import tar from 'tar-stream';
import bz2 from 'unbzip2-stream';

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const ARCHIVE = 'sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16';
const MODELS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'models');

/** Файлы модели: имя внутри архива → путь в `models/` и ожидаемый размер (защита от битой загрузки). */
const FROM_ARCHIVE = {
  'model.int8.onnx': { target: 'gigaam/model.int8.onnx', size: 224893661 },
  'tokens.txt': { target: 'gigaam/tokens.txt', size: 2007 },
  LICENSE: { target: 'gigaam/LICENSE', size: 1070 },
};
const VAD = { url: `${RELEASE}/silero_vad.onnx`, target: 'silero_vad.onnx', size: 643854 };

async function hasFile(target, size) {
  try {
    return (await stat(join(MODELS_DIR, target))).size === size;
  } catch {
    return false;
  }
}

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  return Readable.fromWeb(res.body);
}

/** Запись во временный файл и rename: оборванная загрузка не оставит битую модель. */
async function save(stream, target, size) {
  const path = join(MODELS_DIR, target);
  const tmp = `${path}.part`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await pipeline(stream, createWriteStream(tmp));
    const written = (await stat(tmp)).size;
    if (written !== size) throw new Error(`${target}: размер ${written} вместо ${size}`);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function fetchVad() {
  if (await hasFile(VAD.target, VAD.size)) return;
  console.log(`[fetch-model] ${VAD.target}`);
  await save(await download(VAD.url), VAD.target, VAD.size);
}

async function fetchGigaAm() {
  const states = await Promise.all(Object.values(FROM_ARCHIVE).map((f) => hasFile(f.target, f.size)));
  if (states.every(Boolean)) return;
  console.log(`[fetch-model] ${ARCHIVE} (~163 МБ)`);
  const extract = tar.extract();
  // Ошибка любого звена (сеть, bzip2, tar) оборвёт и цикл по записям ниже.
  const unpacking = pipeline(await download(`${RELEASE}/${ARCHIVE}.tar.bz2`), bz2(), extract);
  const found = new Set();
  for await (const entry of extract) {
    const name = entry.header.name.split('/').pop();
    const file = entry.header.type === 'file' ? FROM_ARCHIVE[name] : undefined;
    if (file) {
      await save(entry, file.target, file.size);
      found.add(name);
    } else {
      entry.resume();
    }
  }
  await unpacking;
  const absent = Object.keys(FROM_ARCHIVE).filter((name) => !found.has(name));
  if (absent.length > 0) throw new Error(`в архиве нет файлов: ${absent.join(', ')}`);
}

try {
  await fetchVad();
  await fetchGigaAm();
  const model = 'wespeaker_en_voxceleb_resnet34.onnx';
  if (!(await hasFile('speaker.onnx', 26534404))) {
    await save(
      await download(RELEASE.replace('asr-models', 'speaker-recongition-models') + '/' + model),
      'speaker.onnx',
      26534404,
    );
  }
  const hash = createHash('sha256')
    .update(await readFile(join(MODELS_DIR, 'speaker.onnx')))
    .digest('hex');
  if (hash !== '6928c40c3b5c695352998c261cb6f2250c4e52a991e324c0f63c2e10fe7c31f8')
    throw new Error('Контрольная сумма модели WeSpeaker не совпадает');
  console.log('[fetch-model] готово');
} catch (err) {
  console.warn(`[fetch-model] модель не загружена: ${err.message}`);
  process.exitCode = 1;
}
