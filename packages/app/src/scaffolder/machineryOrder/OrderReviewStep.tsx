/**
 * The scaffolder's review step with the effective values of an order
 * (#316): the scaffolder's own review table ({@link ReviewState}), but a
 * `MachineryOrderParameters` field lists every parameter that takes effect,
 * defaults marked as such, instead of only those filled in. See review.ts.
 *
 * Only what is shown changes: "Create" hands the scaffolder its own form
 * state, so the order sent is the same as without this step. Templates
 * without the field look as before.
 *
 * Registered app-wide as `ReviewStepComponent` of the ScaffolderPage.
 *
 * @packageDocumentation
 */
import { useMemo, useState } from 'react';
import { Box, Button } from '@material-ui/core';
import { ReviewStepProps } from '@backstage/plugin-scaffolder-react';
import { ReviewState } from '@backstage/plugin-scaffolder-react/alpha';
import { orderReviewState } from './review';

export const OrderReviewStep = (props: ReviewStepProps) => {
  const { formData, steps, handleBack, handleCreate, disableButtons } = props;
  // The scaffolder does not disable its buttons while it creates the task
  // for a custom review step; a second click would create a second task.
  const [creating, setCreating] = useState(false);
  const shown = useMemo(
    () => orderReviewState(formData, steps as any[]),
    [formData, steps],
  );
  return (
    <>
      <ReviewState formState={shown.formData} schemas={shown.steps} />
      <Box display="flex" justifyContent="flex-end" mt={2} style={{ gap: 8 }}>
        <Button onClick={handleBack} disabled={disableButtons || creating}>
          Back
        </Button>
        <Button
          variant="contained"
          color="primary"
          disabled={disableButtons || creating}
          onClick={async () => {
            setCreating(true);
            try {
              // Typed void, but the Stepper's handleCreate is async.
              await (handleCreate as () => unknown)();
            } finally {
              setCreating(false);
            }
          }}
        >
          Create
        </Button>
      </Box>
    </>
  );
};
