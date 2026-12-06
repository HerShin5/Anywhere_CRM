import { type ConnectorDriverContract, type ConnectorManifest } from "./connector-manifest.js";
export interface DriverComplianceOptions<TContext, TDiscovery, TResult> {
    driver: ConnectorDriverContract<TContext, TDiscovery, TResult>;
    validManifest: ConnectorManifest;
    invalidManifest: ConnectorManifest;
    context: TContext;
    knownToolName: string;
    knownToolInput: Record<string, unknown>;
    maxTools: number;
    getToolNames(discovery: TDiscovery): string[];
    validateKnownResult(result: TResult): void;
    isUnknownToolDenied(error: unknown): boolean;
}
export interface DriverComplianceReport {
    ok: true;
    driverType: string;
    toolsDiscovered: number;
    manifestValidation: true;
    contextMinimized: true;
    healthEvidence: true;
    knownToolInvoked: true;
    unknownToolDenied: true;
    connectionClosed: true;
}
export declare function runConnectorDriverComplianceSuite<TContext, TDiscovery, TResult>(options: DriverComplianceOptions<TContext, TDiscovery, TResult>): Promise<DriverComplianceReport>;
