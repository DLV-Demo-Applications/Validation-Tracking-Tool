// Only static, app-authored messages belong here. Never include environment
// values, provider errors, connection strings or credential-bearing causes.
export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigurationError';
  }
}