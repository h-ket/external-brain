import { type ApiRequest, noStoreJson, sessionCookieHeader } from '../../../../../lib/api';


export async function POST(_request: ApiRequest) {
  const response = noStoreJson({ authenticated: false });
  response.headers.set('Set-Cookie', sessionCookieHeader(0));
  return response;
}
