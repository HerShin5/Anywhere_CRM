import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
export class MediaStorageService {
    rootPath;
    constructor(rootPath) {
        this.rootPath = rootPath;
    }
    async initialize() {
        await mkdir(this.rootPath, { recursive: true, mode: 0o700 });
    }
    async save(buffer, fileName) {
        await this.initialize();
        const extension = path.extname(fileName).toLowerCase();
        const safeExtension = /^\.[a-z0-9]{1,10}$/u.test(extension) ? extension : "";
        const storageKey = `${randomUUID()}${safeExtension}`;
        await writeFile(this.resolve(storageKey), buffer, { flag: "wx", mode: 0o600 });
        return storageKey;
    }
    resolve(storageKey) {
        if (!/^[a-f0-9-]{36}(?:\.[a-z0-9]{1,10})?$/u.test(storageKey)) {
            throw new Error("Invalid media storage key");
        }
        return path.join(this.rootPath, storageKey);
    }
    async remove(storageKey) {
        await unlink(this.resolve(storageKey)).catch((error) => {
            if (error.code !== "ENOENT")
                throw error;
        });
    }
}
//# sourceMappingURL=media-storage.js.map