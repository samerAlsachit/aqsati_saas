export interface ApiConfig {
  databaseUrl: string;
  jwksUrl: string;
  /** Tests lower it to prove the pool cannot leak a tenant between requests. */
  poolSize?: number;
}

export const API_CONFIG = Symbol('API_CONFIG');

export function configFromEnv(env: NodeJS.ProcessEnv): ApiConfig {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  return { databaseUrl: required('DATABASE_URL'), jwksUrl: required('JWKS_URL') };
}
