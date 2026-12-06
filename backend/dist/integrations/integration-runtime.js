let repository = null;
let service = null;
let localRunnerService = null;
export function setIntegrationRepository(value) {
    repository = value;
}
export function getIntegrationRepository() {
    return repository;
}
export function setIntegrationControlPlaneService(value) {
    service = value;
}
export function getIntegrationControlPlaneService() {
    return service;
}
export function setLocalRunnerService(value) {
    localRunnerService = value;
}
export function getLocalRunnerService() {
    return localRunnerService;
}
