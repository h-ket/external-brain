import { noStoreJson } from '../../../../lib/api';
import { APP_VERSION } from '../../../../lib/version';


export async function GET() {
  return noStoreJson({ ok: true, name: 'external-brain', version: APP_VERSION, time: new Date().toISOString() });
}
