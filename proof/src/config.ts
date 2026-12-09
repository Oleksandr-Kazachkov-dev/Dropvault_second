/** Where the running stack lives and how the proofs log in as the seeded admin. */
export interface ProofConfig {
  apiUrl: string;
  mockUrl: string;
  adminUsername: string;
  adminPassword: string;
}

/** Read the proof configuration from the environment, with defaults for a local compose stack. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ProofConfig {
  return {
    apiUrl: env.API_URL ?? 'http://127.0.0.1:4200',
    mockUrl: env.MOCK_URL ?? 'http://127.0.0.1:4300',
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? '',
  };
}
