export interface Config {
  app?: {
    auth?: {
      /**
       * Shows the Zitadel/OIDC button on the SignInPage. Set via
       * AUTH_OIDC_ENABLED; the backend loads the OIDC provider from the same
       * env var.
       * @visibility frontend
       */
      oidcEnabled?: boolean | string;
      /**
       * Shows the guest button on the SignInPage. Set via AUTH_GUEST_ENABLED;
       * the backend loads the guest provider unless it is false.
       * @visibility frontend
       */
      guestEnabled?: boolean | string;
    };
  };
  ragAi?: {
    /**
     * Shows the RAG-AI assistant (sidebar entry, ctrl+,). Set via
     * RAG_AI_ENABLED; the backend loads the rag-ai plugin from the same key.
     * @visibility frontend
     */
    enabled?: boolean | string;
    /**
     * Suggested questions shown as chips above the question box of the
     * "Ask AI" dialog. A click asks the question live (no cached answer);
     * `link` is shown next to the answer, e.g. a filtered catalog page.
     * Unset or empty: no chips.
     * @deepVisibility frontend
     */
    pinnedQuestions?: Array<{
      question: string;
      link?: {
        title: string;
        /** App-relative path (/catalog?...) or absolute URL. */
        url: string;
      };
    }>;
  };
  permission?: {
    templateAudience?: {
      /**
       * The platform groups of the permission policy (entity refs; default
       * DEFAULT_PLATFORM_GROUPS of plugins/sthings-common). The backend
       * policy enforces them; the app reads them only to offer the
       * management cluster picker to platform users (docs/machinery-order.md).
       * @visibility frontend
       */
      platformGroups?: string[];
    };
  };
  /** machinery-order-service (#291, docs/machinery-order.md). */
  machineryOrder?: {
    /**
     * ID of the ZITADEL project the order service accepts tokens for
     * (MACHINERY_ORDER_ZITADEL_PROJECT_ID). The order fields ask for the
     * user's access token with this project's audience and roles. Unset:
     * the fields say ordering is not configured. baseUrl stays
     * backend-only (packages/backend/config.d.ts).
     * @visibility frontend
     */
    zitadelProjectId?: string;
    /**
     * Base URL of the order service UI (MACHINERY_ORDER_UI_URL): the order
     * status card links the order there (#368). Unset: no link.
     * @visibility frontend
     */
    uiUrl?: string;
    /** Suggestions from free text on /offerings (#264). */
    suggest?: {
      /**
       * The order form a suggestion opens, as <namespace>/<name> of a
       * template with the fields of "Order from catalog". Unset: the box is
       * not shown.
       * @visibility frontend
       */
      orderTemplate?: string;
    };
  };
}
