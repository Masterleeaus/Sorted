import { describe, expect, it } from 'vitest';
import { CentralServiceError, readCentralServiceConfig } from './central-service-client';

describe('readCentralServiceConfig', () => {
  const tool = {
    TITAN_CENTRAL_ORIGIN: 'https://central.test.invalid',
    TITAN_SERVICE_TOKEN_URL: 'https://auth.test.invalid/oidc/token',
    TITAN_SERVICE_CLIENT_ID: 'svc-id',
    TITAN_SERVICE_CLIENT_SECRET: 'svc-secret',
    TITAN_SERVICE_RESOURCE: 'urn:titan-central:product:sorted',
  };

  it("reads the names Central's provisioning tool writes into sorted.env", () => {
    expect(readCentralServiceConfig(tool)).toEqual({
      origin: 'https://central.test.invalid',
      tokenEndpoint: 'https://auth.test.invalid/oidc/token',
      clientId: 'svc-id',
      clientSecret: 'svc-secret',
      audience: 'urn:titan-central:product:sorted',
    });
  });

  it('still reads the older TITAN_CENTRAL_* names', () => {
    expect(readCentralServiceConfig({
      TITAN_CENTRAL_ORIGIN: 'https://central.test.invalid',
      TITAN_CENTRAL_TOKEN_ENDPOINT: 'https://auth.test.invalid/oidc/token',
      TITAN_CENTRAL_SERVICE_CLIENT_ID: 'old-id',
      TITAN_CENTRAL_SERVICE_CLIENT_SECRET: 'old-secret',
      TITAN_CENTRAL_PRODUCT_AUDIENCE: 'urn:titan-central:product:sorted',
    }).clientId).toBe('old-id');
  });

  it('fails closed when a value is missing', () => {
    expect(() => readCentralServiceConfig({ ...tool, TITAN_SERVICE_CLIENT_SECRET: '' })).toThrow(CentralServiceError);
  });
});
