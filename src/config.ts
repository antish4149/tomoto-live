function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
export const config = {
  databaseUrl: required('DATABASE_URL'),
  redisUrl: required('REDIS_URL'),
  jwtSecret: required('JWT_SECRET'),
  webhookSecret: required('WEBHOOK_SECRET'),
  evalHooks: process.env.ENABLE_EVAL_HOOKS === 'true',
  port: Number(process.env.PORT ?? 3000),
};
