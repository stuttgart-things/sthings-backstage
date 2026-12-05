import {
  ScmIntegrationsApi,
  scmIntegrationsApiRef,
  ScmAuth,
} from '@backstage/integration-react';
import {
  AnyApiFactory,
  configApiRef,
  createApiFactory,
  createApiRef,
  discoveryApiRef,
  fetchApiRef,
  identityApiRef,
  oauthRequestApiRef,
  OAuthApi,
  ProfileInfoApi,
  BackstageIdentityApi,
  SessionApi,
  storageApiRef,
} from '@backstage/core-plugin-api';
import { VisitsStorageApi, visitsApiRef } from '@backstage/plugin-home';
import { OAuth2 } from '@backstage/core-app-api';
import { ragAiApiRef, RoadieRagAiClient } from '@roadiehq/rag-ai';
import {
  MachineryOrderClient,
  machineryOrderApiRef,
} from './scaffolder/machineryOrder/api';

// Generic OIDC auth API — used to talk to any OIDC IdP configured under
// auth.providers.oidc in app-config (today: Zitadel for the PR-preview auth
// spike, sthings-backstage#82). The factory below is registered
// unconditionally, but only takes effect when the backend module is loaded
// (AUTH_OIDC_ENABLED=true) and the SignInPage offers it as a choice
// (app.auth.oidcEnabled=true).
export const oidcAuthApiRef = createApiRef<
  OAuthApi & ProfileInfoApi & BackstageIdentityApi & SessionApi
>({
  id: 'auth.oidc',
});

export const apis: AnyApiFactory[] = [
  // Page visits for HomePageRecentlyVisited/TopVisited (#242), kept per user
  // in the StorageApi.
  createApiFactory({
    api: visitsApiRef,
    deps: { storageApi: storageApiRef, identityApi: identityApiRef },
    factory: ({ storageApi, identityApi }) =>
      VisitsStorageApi.create({ storageApi, identityApi }),
  }),
  createApiFactory({
    api: scmIntegrationsApiRef,
    deps: { configApi: configApiRef },
    factory: ({ configApi }) => ScmIntegrationsApi.fromConfig(configApi),
  }),
  ScmAuth.createDefaultApiFactory(),
  // Roadie RAG-AI ("Ask AI"). ragAiPlugin brings this factory itself, but the
  // hybrid app (convertLegacyAppOptions/convertLegacyAppRoot in App.tsx) only
  // discovers plugins from the converted route tree, and nothing of
  // ragAiPlugin is mounted there: the Ask AI modal (components/askAi) is our
  // own component in Root's sidebar that only uses ragAiApiRef. Without this
  // factory, opening it throws NotImplementedError for
  // apiRef{plugin.rag-ai.api}. Same factory as the plugin's; harmless while
  // ragAi.enabled is false (nothing calls it).
  createApiFactory({
    api: ragAiApiRef,
    deps: {
      configApi: configApiRef,
      discoveryApi: discoveryApiRef,
      fetchApi: fetchApiRef,
      identityApi: identityApiRef,
    },
    factory: ({ configApi, discoveryApi, fetchApi, identityApi }) =>
      new RoadieRagAiClient({ configApi, discoveryApi, fetchApi, identityApi }),
  }),
  // Backend plugin `orders` for the machinery order fields (#291).
  createApiFactory({
    api: machineryOrderApiRef,
    deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
    factory: ({ discoveryApi, fetchApi }) =>
      new MachineryOrderClient({ discoveryApi, fetchApi }),
  }),
  createApiFactory({
    api: oidcAuthApiRef,
    deps: {
      configApi: configApiRef,
      discoveryApi: discoveryApiRef,
      oauthRequestApi: oauthRequestApiRef,
    },
    factory: ({ configApi, discoveryApi, oauthRequestApi }) =>
      OAuth2.create({
        configApi,
        discoveryApi,
        oauthRequestApi,
        provider: {
          id: 'oidc',
          title: 'OIDC',
          icon: () => null,
        },
        environment:
          configApi.getOptionalString('auth.environment') ?? 'development',
        defaultScopes: ['openid', 'profile', 'email'],
      }),
  }),
];
