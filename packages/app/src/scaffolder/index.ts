import { scaffolderPlugin } from '@backstage/plugin-scaffolder';
import { createScaffolderFieldExtension } from '@backstage/plugin-scaffolder-react';

// Machinery Claim Picker: ordered XRs from the live inventory (stuttgart-things/machinery)
import { MachineryClaimPickerExtension } from './MachineryClaimPickerExtension';

export const MachineryClaimPickerFieldExtension = scaffolderPlugin.provide(
  createScaffolderFieldExtension({
    name: 'MachineryClaimPicker',
    component: MachineryClaimPickerExtension,
  }),
);

// Resize a VM: current -> new size and the concrete restart window (#378)
import { VmResizeSummary } from './vmResize/VmResizeSummary';

export const VmResizeSummaryFieldExtension = scaffolderPlugin.provide(
  createScaffolderFieldExtension({
    name: 'VmResizeSummary',
    component: VmResizeSummary,
  }),
);

// Order owner: "for whom?" -- the signed-in user or one of their groups
import { OrderOwnerPickerExtension } from './OrderOwnerPickerExtension';

export const OrderOwnerPickerFieldExtension = scaffolderPlugin.provide(
  createScaffolderFieldExtension({
    name: 'OrderOwnerPicker',
    component: OrderOwnerPickerExtension,
  }),
);

// Ordering through the order service (#291): template and cluster pickers,
// parameters
import {
  MachineryOrderTemplatePicker,
  machineryOrderTemplateValidation,
} from './machineryOrder/MachineryOrderTemplatePicker';
import {
  MachineryOrderClusterPicker,
  machineryOrderClusterValidation,
} from './machineryOrder/MachineryOrderClusterPicker';
import {
  MachineryOrderParameters,
  machineryOrderParametersValidation,
} from './machineryOrder/MachineryOrderParameters';

export const MachineryOrderTemplatePickerFieldExtension =
  scaffolderPlugin.provide(
    createScaffolderFieldExtension({
      name: 'MachineryOrderTemplatePicker',
      component: MachineryOrderTemplatePicker,
      validation: machineryOrderTemplateValidation,
    }),
  );

export const MachineryOrderClusterPickerFieldExtension =
  scaffolderPlugin.provide(
    createScaffolderFieldExtension({
      name: 'MachineryOrderClusterPicker',
      component: MachineryOrderClusterPicker,
      validation: machineryOrderClusterValidation,
    }),
  );

export const MachineryOrderParametersFieldExtension = scaffolderPlugin.provide(
  createScaffolderFieldExtension({
    name: 'MachineryOrderParameters',
    component: MachineryOrderParameters,
    validation: machineryOrderParametersValidation,
  }),
);

// Review step that shows an order's effective values, defaults included (#316)
export { OrderReviewStep } from './machineryOrder/OrderReviewStep';

// The result of an order: a callout with what to do next
export { OrderOutputs } from './OrderOutputs';

// Custom template card (clickable body + prominent CTA)
export { TemplateCard } from './TemplateCard';

// Template groups on /create: worker steps last
export { templateGroups } from './templateGroups';

// Also export the raw components if needed
export { MachineryClaimPickerExtension, OrderOwnerPickerExtension };
