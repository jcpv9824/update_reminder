const env = process.env;
const prod = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main';
const endpoint = prod ? 'https://erpupdsch4645-api.azurewebsites.net/api' : 'https://erpupdsch4645-qa-api.azurewebsites.net/api';
if (env.VITE_API_BASE_URL !== endpoint) throw Error('Destino API incorrecto para el portal');
for (const key of ['CLIENTS_READ', 'OBSERVED_INVENTORY', 'DIRECTORY_V2']) {
  if (env['VITE_PORTAL_CATALOG_' + key + '_ENABLED'] !== 'true') throw Error('Perfil de consulta incompleto en ' + key);
}
