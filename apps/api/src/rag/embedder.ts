import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface EmbeddingResult {
  vectors: Float32Array[];
  modelName: string;
}

const DIM = 384;

function stemWord(w: string): string {
  if (w.length <= 4) return w;
  return w
    .replace(/(?:ations?|ization|ments?|ness|ities|ably|ibly|ings?|edly|ers?|ies)$/i, '')
    .replace(/(?:ed|es|ly|s)$/i, '');
}

function addSignedHashFeature(vec: Float32Array, feature: string, weight: number): void {
  const hash = crypto.createHash('md5').update(feature).digest();
  const bucket = hash.readUInt32LE(0) % DIM;
  const sign = (hash[4] & 1) === 0 ? 1 : -1;
  vec[bucket] += sign * weight;
}

export function normalizeVector(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-12) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] /= norm;
    }
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

export function localDeterministicEmbed(text: string): Float32Array {
  const vec = new Float32Array(DIM);
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9$%.\-_\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return vec;

  const tokens = cleaned.split(' ').filter((t) => t.length >= 2);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    addSignedHashFeature(vec, `w:${tok}`, 1.2);
    const stem = stemWord(tok);
    if (stem !== tok && stem.length >= 3) {
      addSignedHashFeature(vec, `s:${stem}`, 0.9);
    }
    if (i + 1 < tokens.length) {
      addSignedHashFeature(vec, `b:${tok}_${tokens[i + 1]}`, 1.0);
    }
    if (tok.length >= 4 && tok.length <= 24) {
      for (let c = 0; c <= tok.length - 3; c++) {
        addSignedHashFeature(vec, `c3:${tok.slice(c, c + 3)}`, 0.35);
      }
    }
  }

  return normalizeVector(vec);
}

type FeaturePipeline = (
  texts: string[],
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

export class Embedder {
  private readonly mode: 'auto' | 'local-fast';
  private readonly modelCacheDir: string;
  private pipelinePromise: Promise<FeaturePipeline | null> | null = null;
  private activeModelName = 'local-ngram-384';

  constructor(options: { mode: 'auto' | 'local-fast'; modelCacheDir: string }) {
    this.mode = options.mode;
    this.modelCacheDir = options.modelCacheDir;
  }

  public getStatusName(): string {
    return this.activeModelName;
  }

  private async getOnnxPipeline(): Promise<FeaturePipeline | null> {
    if (this.mode === 'local-fast') {
      return null;
    }
    if (!this.pipelinePromise) {
      this.pipelinePromise = (async () => {
        try {
          fs.mkdirSync(this.modelCacheDir, { recursive: true });
          const transformers = await import('@huggingface/transformers');
          transformers.env.cacheDir = this.modelCacheDir;
          transformers.env.allowLocalModels = true;
          const isCached = checkHasCachedOnnxModel(this.modelCacheDir);
          const loadPromise = transformers.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
            dtype: 'q8',
          });
          const pipe = isCached
            ? await loadPromise
            : await Promise.race([
                loadPromise,
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('ONNX model download timeout')), 20000),
                ),
              ]);
          this.activeModelName = 'Xenova/all-MiniLM-L6-v2';
          return pipe as unknown as FeaturePipeline;
        } catch {
          this.activeModelName = 'local-ngram-384';
          return null;
        }
      })();
    }
    return this.pipelinePromise;
  }

  public async warmUp(): Promise<string> {
    await this.getOnnxPipeline();
    return this.activeModelName;
  }

  public async embedTexts(texts: string[]): Promise<EmbeddingResult> {
    if (texts.length === 0) {
      return { vectors: [], modelName: this.activeModelName };
    }

    const pipe = await this.getOnnxPipeline();
    if (!pipe) {
      return {
        vectors: texts.map((t) => localDeterministicEmbed(t)),
        modelName: 'local-ngram-384',
      };
    }

    try {
      const vectors: Float32Array[] = [];
      const batchSize = 16;
      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 4000));
        const output = await pipe(batch, { pooling: 'mean', normalize: true });
        const dim = output.dims[output.dims.length - 1] || DIM;
        const flat = output.data;
        for (let r = 0; r < batch.length; r++) {
          const slice = new Float32Array(dim);
          for (let d = 0; d < dim; d++) {
            slice[d] = Number(flat[r * dim + d]);
          }
          vectors.push(normalizeVector(slice));
        }
      }
      return { vectors, modelName: 'Xenova/all-MiniLM-L6-v2' };
    } catch {
      this.activeModelName = 'local-ngram-384';
      return {
        vectors: texts.map((t) => localDeterministicEmbed(t)),
        modelName: 'local-ngram-384',
      };
    }
  }

  public async embedQuery(query: string, targetModel?: string): Promise<Float32Array> {
    if (targetModel === 'local-ngram-384') {
      return localDeterministicEmbed(query);
    }
    const res = await this.embedTexts([query]);
    return res.vectors[0] ?? localDeterministicEmbed(query);
  }
}

export function checkHasCachedOnnxModel(modelCacheDir: string): boolean {
  const expected = path.join(modelCacheDir, 'Xenova', 'all-MiniLM-L6-v2');
  return fs.existsSync(expected);
}
