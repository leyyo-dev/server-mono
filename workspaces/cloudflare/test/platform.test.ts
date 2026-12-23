import { CloudflareWorkersProvider } from '@leyyo/server-cloudflare';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => CloudflareWorkersProvider.create().http(http).attach());
