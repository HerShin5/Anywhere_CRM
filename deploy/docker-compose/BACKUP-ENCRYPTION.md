# 备份加密（GPG 非对称）说明

2026-12-11 起，两条备份链都用同一把 GPG 公钥加密；**私钥永不上服务器**，
由大哥离线保管（备忘录/密码管理器）。服务器被攻破也解不开历史备份；
代价是：**私钥丢了，加密备份就永远解不开**，所以私钥至少存两处。

- 公钥指纹：`05D9C73F C1D44F81 B67B20AF 51CC1595 90B24B2A`
  （ed25519 主钥 [C] + cv25519 加密子钥 [E]，无过期时间）
- 公钥文件：本目录 `backup-public-key.asc`（非秘密，已进仓库，后端镜像内为
  `/app/deploy/backup-public-key.asc`）
- 私钥：无保护口令（取舍见文末），只以 armored 文本形式由大哥保管。

## 两条备份链

### 1. 应用内数据库备份（backend/src/database-backup.ts）

- 开关：`MYSQL_LOCAL_BACKUP_ENABLED`（compose 默认 `false`；2026-12-11 曾开启实测，大哥对加密犹豫后暂停关回，等决定），
  目录 `MYSQL_LOCAL_BACKUP_DIR`（compose 已指向持久卷 `/app/backend/.data/backups/database`），
  保留 `MYSQL_LOCAL_BACKUP_RETENTION_DAYS` 天（默认 7，过期自动删文件、job 标 expired）。
- 加密配置（任一即可）：
  - `BACKUP_GPG_PUBLIC_KEY_PATH`：公钥文件路径。compose 默认指向镜像内公钥，
    即开启备份即默认加密；**显式设为空** = 主动关闭加密。
  - `BACKUP_GPG_PUBLIC_KEY`：armored 公钥内容直接放 env（换行可写成字面 `\n`）。
  - `BACKUP_GPG_BIN`：gpg 可执行文件路径（默认 `gpg`，后端镜像已装 gnupg）。
- 行为：配置了公钥 → mysqldump 流经 gzip 后**流式**喂给 `gpg --encrypt`，
  产物 `anywhere-<库>-<时间>.sql.gz.gpg`，明文不落盘；公钥/gpg 出问题任务直接失败，
  **绝不退回明文**。未配置公钥 → 旧行为明文 `.sql.gz`，但 job 与维护页明示「未加密」。
- job 记录：`encrypted` + `encryptionRecipient`（指纹）落库，下载接口直接下加密文件。

### 2. 整包备份（backup.sh / restore.sh）

- `backup.sh`：整包（MySQL + uploads + communication-media + deploy.env + secrets 副本）
  默认用本目录 `backup-public-key.asc` 加密成 `<时间戳>.tar.gz.gpg` 并删除明文目录；
  保留最近 `SERVICE_CRM_BACKUP_RETENTION_COUNT` 份（明文目录与加密包一起计数清理）。
  - `SERVICE_CRM_BACKUP_GPG_RECIPIENT=<指纹>`：改用服务器 keyring 已导入的公钥。
  - `SERVICE_CRM_BACKUP_GPG_PUBLIC_KEY_FILE=<路径>`：改用指定公钥文件。
  - `SERVICE_CRM_BACKUP_GPG_DISABLED=true`：主动关加密（明文含 secrets 副本，慎用）。
  - 加密已启用但服务器没装 gpg / 找不到公钥 → 直接失败，不静默出明文。
- `restore.sh`：可直接传加密包
  `restore.sh /opt/service-crm/shared/backups/20261211-120000.tar.gz.gpg`，
  私钥用 `SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE=<私钥文件>` 临时导入
  （或服务器 keyring 已有私钥），解密到临时目录、恢复完自动删明文。
  **恢复完记得把私钥文件从服务器删掉。**

## 恢复：手动解密步骤

应用内备份（`.sql.gz.gpg` → 导入 MySQL）：

```bash
# 1. 把私钥文本存成文件（仅本机/恢复机，权限 600），导入临时 keyring
export GNUPGHOME="$(mktemp -d)"; chmod 700 "$GNUPGHOME"
gpg --batch --import private-backup-key.asc
# 2. 解密（无口令，不会弹密码框）
gpg --batch --decrypt anywhere-xxx.sql.gz.gpg > anywhere-xxx.sql.gz
gzip -t anywhere-xxx.sql.gz
# 3. 导入（或用 CRM 的数据库导入功能上传 .sql.gz）
gzip -dc anywhere-xxx.sql.gz | mysql -u root -p <数据库名>
# 4. 用完删临时 keyring 与明文
rm -rf "$GNUPGHOME" anywhere-xxx.sql.gz
```

整包备份手动解密（不用 restore.sh 时）：

```bash
gpg --batch --decrypt 20261211-120000.tar.gz.gpg | tar -xzf -
# 得到 20261211-120000/ 目录，里面 mysql.sql.gz / uploads.tar.gz / SHA256SUMS 等
```

核对指纹：`gpg --show-keys backup-public-key.asc` 应显示上面的指纹；
解密前可用 `gpg --list-packets 文件.gpg | grep keyid` 看收件子钥。

## 旧明文备份处理（方案，不自动删）

加密启用前的明文备份（应用内 `.sql.gz`、整包时间戳目录）仍然是明文，
含数据库全量、整包还含 secrets 副本。建议大哥拍板后二选一：

1. **加密留存**：在服务器上用公钥把旧明文逐个加密成 `.gpg`、校验可解密后删明文
   （整包目录先 tar 再加密，格式与新备份一致，restore.sh 可直接恢复）。
2. **直接删除**：确认新加密备份已生成且试解密成功后，删掉旧明文
   （应用内备份可在维护页逐个删，或按保留天数等它自动过期）。

在拍板前不要异地明文存放旧备份；它们只有 0700 目录权限保护。

## 私钥无口令的取舍

私钥生成时保护口令为空：好处是大哥把私钥文本存进备忘录/密码管理器即可，
恢复时不用再记一个口令、不会出现「有私钥没口令」解不开；代价是**谁拿到私钥文本
谁就能解密全部备份**，私钥文本本身就是最高机密，等同于所有备份的钥匙。
保管要求：只存加密的备忘录/密码管理器，至少两处，不要发聊天、不要进仓库、
不要放服务器。将来想加口令：`gpg --edit-key <指纹>` 里 `passwd` 即可，
不影响已生成的备份。
