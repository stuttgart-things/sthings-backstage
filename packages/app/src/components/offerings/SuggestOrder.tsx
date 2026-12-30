/**
 * "Describe what you need" (#264): turns free text into a suggested order
 * and opens the order form with it. Orders nothing itself.
 */
import {
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  TextField,
  Typography,
} from '@material-ui/core';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { LinkButton } from '@backstage/core-components';
import { configApiRef, useApi } from '@backstage/core-plugin-api';
import {
  machineryOrderApiRef,
  OrderSuggestion,
} from '../../scaffolder/machineryOrder/api';
import { isMachineryOrderError } from '../../scaffolder/machineryOrder/errors';
import { forgetValueOwners } from '../../scaffolder/machineryOrder/MachineryOrderParameters';
import { OrderFieldStatus } from '../../scaffolder/machineryOrder/OrderFieldStatus';
import { useOrderToken } from '../../scaffolder/machineryOrder/useOrderToken';

/** The order form a suggestion opens, `<namespace>/<name>`. Unset: no box. */
export const SUGGEST_TEMPLATE_CONFIG = 'machineryOrder.suggest.orderTemplate';

/** Limits of claim-machinery-api's intent and the form's reason. */
const MAX_INTENT = 2000;
const MAX_REASON = 500;

const SOURCES: Record<string, string> = {
  said: 'from your text',
  default: 'default',
  assumed: 'assumed',
};

/** Path of the order form, with formData prefilled when given. */
export function orderFormPath(
  orderTemplate: string,
  formData?: Record<string, unknown>,
): string {
  const path = `/create/templates/${orderTemplate}`;
  return formData
    ? `${path}?formData=${encodeURIComponent(JSON.stringify(formData))}`
    : path;
}

const asText = (v: unknown) =>
  Array.isArray(v) ? v.map(String).join(', ') : String(v);

const Line = ({ label, items }: { label: string; items?: string[] }) =>
  items?.length ? (
    <Typography variant="body2" gutterBottom>
      <strong>{label}</strong> {items.join(', ')}
    </Typography>
  ) : null;

const Suggestion = ({
  suggestion,
  intent,
  orderTemplate,
}: {
  suggestion: OrderSuggestion;
  intent: string;
  orderTemplate: string;
}) => {
  const { template, parameters, provenance, questions } = suggestion;
  const reason = intent.slice(0, MAX_REASON);
  const values = Object.entries(parameters ?? {});
  return (
    <Box mt={2} role="region" aria-label="Suggestion">
      <Typography variant="subtitle1" gutterBottom>
        {template ? (
          <>
            Suggestion: <strong>{template}</strong>
          </>
        ) : (
          'No template fits this description.'
        )}
      </Typography>
      {template && values.length > 0 && (
        <Box component="ul" mt={0} mb={1} pl={3}>
          {values.map(([name, value]) => {
            const from = provenance?.[name];
            const source = from && (SOURCES[from.source] ?? from.source);
            const why =
              from?.source === 'assumed' && from.why ? `: ${from.why}` : '';
            return (
              <Typography key={name} component="li" variant="body2">
                {name}: <strong>{asText(value)}</strong>
                {source ? ` (${source}${why})` : ''}
              </Typography>
            );
          })}
        </Box>
      )}
      {template && (
        <>
          <Line label="Still to fill in:" items={suggestion.missing} />
          <Line label="No field for:" items={suggestion.notCovered} />
        </>
      )}
      {questions?.map(q => (
        <Typography key={q} variant="body2" gutterBottom>
          {q}
        </Typography>
      ))}
      <Box display="flex" flexWrap="wrap" mt={1} style={{ gap: 8 }}>
        {template && (
          <LinkButton
            to={orderFormPath(orderTemplate, {
              template,
              params: parameters ?? {},
              reason,
            })}
            onClick={forgetValueOwners}
            color="primary"
            variant="contained"
          >
            Open the form
          </LinkButton>
        )}
        {suggestion.alternatives?.map(name => (
          <LinkButton
            key={name}
            to={orderFormPath(orderTemplate, { template: name, reason })}
            onClick={forgetValueOwners}
            variant="outlined"
          >
            {`Use ${name} instead`}
          </LinkButton>
        ))}
      </Box>
    </Box>
  );
};

type State =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; suggestion: OrderSuggestion; intent: string }
  | { state: 'error'; message: string };

const NO_SUGGESTION = 'No suggestion right now. Use the form directly.';

const SuggestBox = ({ orderTemplate }: { orderTemplate: string }) => {
  const api = useApi(machineryOrderApiRef);
  const order = useOrderToken();
  const [intent, setIntent] = useState('');
  const [result, setResult] = useState<State>({ state: 'idle' });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (order.status === 'notConfigured') return null;

  const { token } = order;
  const text = intent.trim();
  const loading = result.state === 'loading';

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    if (!token || !text || loading) return;
    setResult({ state: 'loading' });
    let next: State;
    try {
      const suggestion = await api.suggest(text, token);
      next = { state: 'ready', suggestion, intent: text };
    } catch (e) {
      if (isMachineryOrderError(e) && e.canSignIn) {
        order.rejectToken(token);
        next = { state: 'idle' };
      } else {
        // 403 and 400 say what is wrong; anything else is not the user's.
        const own =
          isMachineryOrderError(e) &&
          (e.kind === 'forbidden' || e.kind === 'invalid');
        next = {
          state: 'error',
          message: own ? (e as Error).message : NO_SUGGESTION,
        };
      }
    }
    if (mounted.current) setResult(next);
  };

  return (
    <Card variant="outlined" style={{ marginBottom: 24 }}>
      <CardContent>
        <Typography variant="h5" component="h2" gutterBottom>
          Describe what you need
        </Typography>
        <Typography variant="body2" color="textSecondary" gutterBottom>
          An AI suggests a template and values, and you check them in the form.
          Nothing is ordered yet. Do not enter passwords or personal data.
        </Typography>
        {order.status !== 'signedIn' ? (
          <OrderFieldStatus
            order={order}
            result={{ state: 'idle' }}
            retry={() => {}}
            loadingText="Checking your sign-in..."
          />
        ) : (
          <form onSubmit={ask}>
            <TextField
              id="suggest-intent"
              label="What do you need?"
              placeholder="A small Ubuntu VM named web-1"
              value={intent}
              onChange={e => setIntent(e.target.value)}
              inputProps={{ maxLength: MAX_INTENT }}
              fullWidth
              multiline
              maxRows={6}
              margin="dense"
              variant="outlined"
            />
            <Box display="flex" alignItems="center" mt={1} style={{ gap: 16 }}>
              <Button
                type="submit"
                variant="contained"
                color="primary"
                disabled={!text || loading}
              >
                Suggest
              </Button>
              {loading && (
                <CircularProgress size={24} aria-label="Looking for a match" />
              )}
            </Box>
          </form>
        )}
        <div aria-live="polite">
          {result.state === 'error' && (
            <Box
              display="flex"
              alignItems="center"
              flexWrap="wrap"
              mt={2}
              style={{ gap: 16 }}
            >
              <Typography color="error">{result.message}</Typography>
              <LinkButton to={orderFormPath(orderTemplate)} variant="outlined">
                Open the form
              </LinkButton>
            </Box>
          )}
          {result.state === 'ready' && (
            <Suggestion
              suggestion={result.suggestion}
              intent={result.intent}
              orderTemplate={orderTemplate}
            />
          )}
        </div>
      </CardContent>
    </Card>
  );
};

/** The box, when this instance has suggestions configured. */
export const SuggestOrder = () => {
  // getOptional: an unset env var in app-config is '' and means off.
  const configured = useApi(configApiRef).getOptional(SUGGEST_TEMPLATE_CONFIG);
  const orderTemplate = typeof configured === 'string' ? configured.trim() : '';
  return orderTemplate ? <SuggestBox orderTemplate={orderTemplate} /> : null;
};
