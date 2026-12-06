import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";
export async function createEncryptedAuthState(accountId, repository, encryption) {
    const read = async (type, id) => {
        const encrypted = await repository.getSessionValue(accountId, type, id);
        if (!encrypted)
            return null;
        return JSON.parse(encryption.decrypt(encrypted), BufferJSON.reviver);
    };
    const write = async (type, id, value) => {
        const serialized = JSON.stringify(value, BufferJSON.replacer);
        await repository.setSessionValue(accountId, type, id, encryption.encrypt(serialized));
    };
    const creds = (await read("creds", "main")) ?? initAuthCreds();
    const state = {
        creds,
        keys: {
            get: async (type, ids) => {
                const values = {};
                await Promise.all(ids.map(async (id) => {
                    let value = await read(type, id);
                    if (type === "app-state-sync-key" && value) {
                        value = proto.Message.AppStateSyncKeyData.fromObject(value);
                    }
                    if (value)
                        values[id] = value;
                }));
                return values;
            },
            set: async (data) => {
                const operations = [];
                for (const category of Object.keys(data)) {
                    const entries = data[category];
                    if (!entries)
                        continue;
                    for (const [id, value] of Object.entries(entries)) {
                        operations.push(value
                            ? write(category, id, value)
                            : repository.deleteSessionValue(accountId, category, id));
                    }
                }
                await Promise.all(operations);
            },
            clear: () => repository.deleteSessionValue(accountId)
        }
    };
    return {
        state,
        saveCreds: () => write("creds", "main", creds)
    };
}
//# sourceMappingURL=baileys-auth-store.js.map