import type { ApiRequest } from '../../../../lib/api';
import { handleCaptureRequest } from '../../../../lib/capture-api';


export async function POST(request: ApiRequest) {
  return handleCaptureRequest(request);
}
