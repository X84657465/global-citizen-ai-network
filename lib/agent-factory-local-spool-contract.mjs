export const LOCAL_FACTORY_SPOOL_KEY = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export function isLocalSpoolSourceEnvelope(value, taskId) {
  return Boolean(value) && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join(",") === "key,kind,manifest_sha256,schema_version" &&
    value.schema_version === 1 && value.kind === "local-spool-source" &&
    typeof value.key === "string" && LOCAL_FACTORY_SPOOL_KEY.test(value.key) &&
    typeof value.manifest_sha256 === "string" && /^[a-f0-9]{64}$/.test(value.manifest_sha256) &&
    taskId === "local-spool-" + value.key;
}
