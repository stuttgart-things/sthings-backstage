/**
 * What an order field shows instead of its list (#291): not configured,
 * sign-in, loading, or an error with retry. Never an empty list.
 *
 * @packageDocumentation
 */
import { Box, Button, CircularProgress, Typography } from '@material-ui/core';
import { isMachineryOrderError, MESSAGES } from './errors';
import { OrderDataState } from './useOrderData';
import { OrderTokenState } from './useOrderToken';

export const SIGN_IN_LABEL = 'Sign in with ZITADEL';

export interface OrderFieldStatusProps {
  order: OrderTokenState;
  result: OrderDataState<unknown>;
  retry: () => void;
  /** Shown while loading, e.g. "Loading templates...". */
  loadingText: string;
}

function Loading({ text }: { text: string }) {
  return (
    <Box display="flex" alignItems="center" style={{ gap: 16 }}>
      <CircularProgress size={24} />
      <Typography>{text}</Typography>
    </Box>
  );
}

function Problem({
  message,
  action,
  onAction,
  disabled,
}: {
  message?: string;
  action?: string;
  onAction?: () => void;
  disabled?: boolean;
}) {
  return (
    <Box display="flex" alignItems="center" flexWrap="wrap" style={{ gap: 16 }}>
      {message && <Typography color="error">{message}</Typography>}
      {action && onAction && (
        <Button
          variant="outlined"
          color="primary"
          onClick={onAction}
          disabled={disabled}
        >
          {action}
        </Button>
      )}
    </Box>
  );
}

/**
 * The state of the token and the read, or null when the field can show its
 * list (signed in and the read is done).
 */
export function OrderFieldStatus({
  order,
  result,
  retry,
  loadingText,
}: OrderFieldStatusProps) {
  switch (order.status) {
    case 'notConfigured':
      return <Problem message={MESSAGES.notConfigured} />;
    case 'loading':
      return <Loading text={loadingText} />;
    case 'error':
      return (
        <Problem
          message={order.error?.message}
          action="Retry"
          onAction={() => {
            order.refresh();
          }}
        />
      );
    case 'signedOut':
      return (
        <Box>
          {order.error ? (
            <Typography color="error" gutterBottom>
              {isMachineryOrderError(order.error)
                ? order.error.message
                : `Sign-in failed: ${order.error.message}`}
            </Typography>
          ) : (
            <Typography gutterBottom>
              Sign in with ZITADEL to see what you can order.
            </Typography>
          )}
          <Button
            variant="contained"
            color="primary"
            onClick={() => {
              order.signIn();
            }}
            disabled={order.signingIn}
          >
            {SIGN_IN_LABEL}
          </Button>
        </Box>
      );
    default:
      break;
  }
  if (result.state === 'loading') return <Loading text={loadingText} />;
  if (result.state === 'error') {
    const e = result.error;
    // A 401 for a token that was rejected meanwhile: the read with the new
    // token starts with the next effect.
    if (isMachineryOrderError(e) && e.canSignIn) {
      return <Loading text={loadingText} />;
    }
    const canRetry = isMachineryOrderError(e) ? e.canRetry : false;
    return (
      <Problem
        message={
          isMachineryOrderError(e) ? e.message : MESSAGES.unexpectedAnswer
        }
        action={canRetry ? 'Retry' : undefined}
        onAction={retry}
      />
    );
  }
  return null;
}
