export type ConnectorDriverType = "native_mcp" | "microsoft_graph" | "google_workspace" | "google_drive" | "erpnext" | "easypost" | "wecom";
export type ConnectorManifestStage = "planned" | "available";
export type ConnectorAuthentication = "none" | "oauth2" | "api_token";
export interface ConnectorCredentialField {
    key: string;
    label: string;
    secret: true;
    minLength: number;
    maxLength: number;
    help?: string;
}
export interface ConnectorOAuthManifest {
    clientId: string;
    clientSecretEnv?: string;
    scopes: string[];
    profile?: "mcp" | "fixed_oidc";
    authorizationServerUrl?: string;
    metadataUrl?: string;
    acceptedAudiences?: string[];
    useResourceParameter?: boolean;
}
export interface ConnectorManifest {
    schemaVersion: "1.0";
    stage: ConnectorManifestStage;
    driver?: ConnectorDriverType;
    endpoint?: string;
    approvedHosts: string[];
    allowedPorts: number[];
    allowInsecureLoopback?: boolean;
    authentication?: ConnectorAuthentication;
    oauth?: ConnectorOAuthManifest;
    credentialFields?: ConnectorCredentialField[];
    maxTools?: number;
}
export interface ActiveConnectorManifest extends ConnectorManifest {
    stage: "available";
    driver: ConnectorDriverType;
    endpoint: string;
    authentication: ConnectorAuthentication;
}
export interface ManifestValidationOptions {
    environment?: "production" | "development" | "test";
    requireSchemaVersion?: boolean;
    allowedDrivers?: readonly ConnectorDriverType[];
}
export interface DriverHealthResult<TDiscovery = unknown> {
    ok: true;
    latencyMs: number;
    checkedAt: string;
    discovery?: TDiscovery;
    details?: Record<string, unknown>;
}
export interface ConnectorDriverContract<TContext, TDiscovery, TResult> {
    readonly type: ConnectorDriverType;
    validateConfiguration(manifest: ConnectorManifest): Promise<void> | void;
    discoverTools(context: TContext): Promise<TDiscovery>;
    invokeTool(context: TContext, remoteName: string, input: Record<string, unknown>): Promise<TResult>;
    healthCheck(context: TContext): Promise<DriverHealthResult<TDiscovery>>;
    closeConnection(connectionId: string): Promise<void> | void;
}
export declare function validateConnectorManifest(input: unknown, options?: ManifestValidationOptions): ConnectorManifest;
export declare function canonicalJson(value: unknown): string;
export declare function canonicalManifestJson(input: unknown, options?: ManifestValidationOptions): string;
export declare function connectorManifestHash(input: unknown, options?: ManifestValidationOptions): string;
export declare function assertConnectorDriverContract(value: unknown): asserts value is ConnectorDriverContract<unknown, unknown, unknown>;
