// Public demo deployment: remembers whether the server refused the API session because the
// access code (`#access=...` judges' link) is missing or wrong, so the UI can say so instead
// of reporting an unreachable server.
let accessCodeRequired = false;

export function setAccessCodeRequired(required: boolean): void {
  accessCodeRequired = required;
}

export function isAccessCodeRequired(): boolean {
  return accessCodeRequired;
}

export const ACCESS_CODE_REQUIRED_MESSAGE =
  'Live-Demo erfordert den Zugangscode – bitte den Jury-Link öffnen. Angezeigt wird der Offline-Snapshot.';
