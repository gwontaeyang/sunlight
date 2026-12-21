// Puts the live ledger and the M3 campaign behind the product's seam (../liveCheckHook.ts). Loaded only when the
// environment asks for it. Both still read the environment at every call.
import type { LiveChecks } from '../liveCheckHook';
import { campaignModel, checkManagedModelSettings, isApprovedFamily, reserveCampaignHttp } from './campaign';
import { bindLiveLedgerLifecycle, guardLiveRun, stopLiveLedger, watchLiveRun } from './ledger';

export function createLiveChecks(signal?: AbortSignal): LiveChecks {
  if (signal) bindLiveLedgerLifecycle(signal); // pending STOP retries end with the server
  return {
    beginRun({ runId, task, model }) {
      const campaign = campaignModel(process.env, model);
      if (campaign) checkManagedModelSettings();
      return {
        pin: campaign && {
          id: campaign.id,
          approves: (answered) => isApprovedFamily(answered, model),
          stop: () => void stopLiveLedger(campaign.dir, 'model_mismatch'),
        },
        start: (spawnFn) => guardLiveRun(model, { runId, task }, spawnFn, { expectedCaps: campaign?.caps }),
      };
    },
    watch: watchLiveRun,
    reserveRequest: (url) => reserveCampaignHttp(process.env, url),
  };
}
