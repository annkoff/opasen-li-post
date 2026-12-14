// Нейросеть rubert-tiny-toxicity в Web Worker. Текст не покидает браузер.
import { AutoTokenizer, AutoModelForSequenceClassification, env } from '../vendor/transformers/transformers.min.js';

const MODEL = 'cointegrated/rubert-tiny-toxicity';
const LABELS = ['non-toxic', 'insult', 'obscenity', 'threat', 'dangerous'];

env.allowRemoteModels = false; // никаких запросов к huggingface.co
env.allowLocalModels = true;
// путь относительный (от js/nn-worker.js): абсолютный http-URL библиотека считает «удалённой» моделью
env.localModelPath = '../models/';
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages не даёт SharedArrayBuffer
env.backends.onnx.wasm.proxy = false;

// Свой кэш (Cache API): второй заход берёт модель с устройства, без скачивания
if (typeof caches !== 'undefined') {
  const CACHE = 'opasen-model-v1';
  env.useBrowserCache = false;
  env.useCustomCache = true;
  env.customCache = {
    async match(key) { try { return await (await caches.open(CACHE)).match(key); } catch { return undefined; } },
    async put(key, res) { try { await (await caches.open(CACHE)).put(key, res); } catch { /* квота или приватный режим */ } }
  };
}

let ready = null;
function load() {
  if (ready) return ready;
  const files = {};
  const progress = (p) => {
    if (p.status === 'progress' && p.file) {
      files[p.file] = { loaded: p.loaded || 0, total: p.total || 0 };
      const all = Object.values(files);
      const loaded = all.reduce((a, f) => a + f.loaded, 0);
      const total = all.reduce((a, f) => a + f.total, 0);
      self.postMessage({ type: 'progress', loaded, total });
    }
  };
  ready = (async () => {
    const tokenizer = await AutoTokenizer.from_pretrained(MODEL, { progress_callback: progress });
    const model = await AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback: progress });
    return { tokenizer, model };
  })();
  ready.catch(() => { ready = null; });
  return ready;
}

self.onmessage = async (e) => {
  const { type, id, text } = e.data || {};
  try {
    if (type === 'load') {
      await load();
      self.postMessage({ type: 'ready' });
      return;
    }
    if (type === 'classify') {
      const { tokenizer, model } = await load();
      const inputs = await tokenizer(String(text || '').slice(0, 2000), { truncation: true, max_length: 512 });
      const { logits } = await model(inputs);
      const probs = Array.from(logits.data).map((x) => 1 / (1 + Math.exp(-x))); // multi-label: сигмоида
      const out = Object.fromEntries(LABELS.map((l, i) => [l, probs[i]]));
      // формула из карточки модели
      out.toxicity = 1 - out['non-toxic'] * (1 - out.dangerous);
      self.postMessage({ type: 'result', id, scores: out });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err && err.message || err) });
  }
};
