import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class FileStore {
  private readonly rootDir: string;

  constructor(storageDir: string) {
    this.rootDir = path.resolve(storageDir);
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private assertInsideRoot(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(this.rootDir + path.sep) && resolved !== this.rootDir) {
      throw new Error('Invalid storage path outside storage root');
    }
    return resolved;
  }

  public sanitizeFilename(originalName: string): string {
    const base = path.basename(originalName).replace(/[^\w.\-() ]+/g, '_').trim();
    return base || 'document';
  }

  public async storeUploadedFile(params: {
    userId: string;
    documentId: string;
    versionId: string;
    originalName: string;
    tempFilePath: string;
  }): Promise<{ relativePath: string; absolutePath: string; sha256: string; sizeBytes: number }> {
    const safeName = this.sanitizeFilename(params.originalName);
    const targetDir = this.assertInsideRoot(
      path.join(this.rootDir, params.userId, params.documentId, params.versionId),
    );
    fs.mkdirSync(targetDir, { recursive: true });

    const targetPath = this.assertInsideRoot(path.join(targetDir, safeName));
    const fileBuffer = await fs.promises.readFile(params.tempFilePath);
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    await fs.promises.writeFile(targetPath, fileBuffer);
    await fs.promises.unlink(params.tempFilePath).catch(() => undefined);

    const relativePath = path.relative(this.rootDir, targetPath);
    return {
      relativePath,
      absolutePath: targetPath,
      sha256,
      sizeBytes: fileBuffer.byteLength,
    };
  }

  public resolveVersionFile(relativePath: string): string {
    return this.assertInsideRoot(path.join(this.rootDir, relativePath));
  }

  public async readVersionFile(relativePath: string): Promise<Buffer> {
    const absPath = this.resolveVersionFile(relativePath);
    return fs.promises.readFile(absPath);
  }

  public async deleteVersionDirectory(userId: string, documentId: string, versionId: string): Promise<void> {
    const targetDir = this.assertInsideRoot(path.join(this.rootDir, userId, documentId, versionId));
    await fs.promises.rm(targetDir, { recursive: true, force: true });
  }

  public async deleteDocumentDirectory(userId: string, documentId: string): Promise<void> {
    const targetDir = this.assertInsideRoot(path.join(this.rootDir, userId, documentId));
    await fs.promises.rm(targetDir, { recursive: true, force: true });
  }

  public async deleteUserDirectory(userId: string): Promise<void> {
    const targetDir = this.assertInsideRoot(path.join(this.rootDir, userId));
    await fs.promises.rm(targetDir, { recursive: true, force: true });
  }
}
