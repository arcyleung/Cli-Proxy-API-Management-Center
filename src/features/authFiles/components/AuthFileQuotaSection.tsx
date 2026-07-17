import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  ANTIGRAVITY_CONFIG,
  CLAUDE_CONFIG,
  CODEX_CONFIG,
  KIMI_CONFIG,
  XAI_CONFIG,
} from '@/components/quota';
import {
  captureQuotaCacheGeneration,
  commitIfQuotaCacheCurrent,
  useNotificationStore,
  useQuotaStore,
} from '@/stores';
import type { AuthFileItem } from '@/types';
import { getStatusFromError } from '@/utils/quota';
import {
  isRuntimeOnlyAuthFile,
  resolveQuotaErrorMessage,
  type QuotaProviderType,
} from '@/features/authFiles/constants';
import { Button } from '@/components/ui/Button';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { IconRefreshCw } from '@/components/ui/icons';
import { QuotaProgressBar } from '@/features/authFiles/components/QuotaProgressBar';
import { authFilesApi } from '@/services/api';
import styles from '@/pages/AuthFilesPage.module.scss';

type QuotaState = { status?: string; error?: string; errorStatus?: number } | undefined;

const assertNever = (value: never): never => {
  throw new Error(`Unsupported quota type: ${value}`);
};

const getQuotaConfig = (type: QuotaProviderType) => {
  if (type === 'antigravity') return ANTIGRAVITY_CONFIG;
  if (type === 'claude') return CLAUDE_CONFIG;
  if (type === 'codex') return CODEX_CONFIG;
  if (type === 'kimi') return KIMI_CONFIG;
  if (type === 'xai') return XAI_CONFIG;
  return assertNever(type);
};

export type AuthFileQuotaSectionProps = {
  file: AuthFileItem;
  quotaType: QuotaProviderType;
  disableControls: boolean;
  onAutoUseBankedResetChange?: (fileName: string, enabled: boolean) => void;
};

const readAutoUseBankedReset = (file: AuthFileItem): boolean => {
  const raw = file.auto_use_banked_reset ?? file['auto_use_banked_reset'];
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    return trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'on';
  }
  return false;
};

const readAuthIndex = (file: AuthFileItem): string => {
  const raw = file.auth_index ?? file.authIndex ?? file['auth_index'];
  if (raw == null) return '';
  return String(raw).trim();
};

export function AuthFileQuotaSection(props: AuthFileQuotaSectionProps) {
  const { file, quotaType, disableControls, onAutoUseBankedResetChange } = props;
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const [resettingQuota, setResettingQuota] = useState(false);
  const [autoUseBankedReset, setAutoUseBankedReset] = useState(() => readAutoUseBankedReset(file));
  const [autoUseUpdating, setAutoUseUpdating] = useState(false);

  useEffect(() => {
    setAutoUseBankedReset(readAutoUseBankedReset(file));
  }, [file]);

  const quota = useQuotaStore((state) => {
    if (quotaType === 'antigravity') return state.antigravityQuota[file.name] as QuotaState;
    if (quotaType === 'claude') return state.claudeQuota[file.name] as QuotaState;
    if (quotaType === 'codex') return state.codexQuota[file.name] as QuotaState;
    if (quotaType === 'kimi') return state.kimiQuota[file.name] as QuotaState;
    if (quotaType === 'xai') return state.xaiQuota[file.name] as QuotaState;
    return assertNever(quotaType);
  });

  const updateQuotaState = useQuotaStore((state) => {
    if (quotaType === 'antigravity')
      return state.setAntigravityQuota as unknown as (updater: unknown) => void;
    if (quotaType === 'claude')
      return state.setClaudeQuota as unknown as (updater: unknown) => void;
    if (quotaType === 'codex') return state.setCodexQuota as unknown as (updater: unknown) => void;
    if (quotaType === 'kimi') return state.setKimiQuota as unknown as (updater: unknown) => void;
    if (quotaType === 'xai') return state.setXaiQuota as unknown as (updater: unknown) => void;
    return assertNever(quotaType);
  });

  const refreshQuotaForFile = useCallback(
    async (fileOverride?: AuthFileItem) => {
      const targetFile = fileOverride ?? file;
      if (disableControls) return;
      if (isRuntimeOnlyAuthFile(targetFile)) return;
      if (targetFile.disabled) return;
      if (quota?.status === 'loading') return;

      const config = getQuotaConfig(quotaType) as unknown as {
        i18nPrefix: string;
        fetchQuota: (file: AuthFileItem, t: TFunction) => Promise<unknown>;
        buildLoadingState: () => unknown;
        buildSuccessState: (data: unknown) => unknown;
        buildErrorState: (message: string, status?: number) => unknown;
        renderQuotaItems: (quota: unknown, t: TFunction, helpers: unknown) => unknown;
      };
      const cacheGeneration = captureQuotaCacheGeneration();

      updateQuotaState((prev: Record<string, unknown>) => ({
        ...prev,
        [targetFile.name]: config.buildLoadingState(),
      }));

      try {
        const data = await config.fetchQuota(targetFile, t);
        commitIfQuotaCacheCurrent(cacheGeneration, () => {
          updateQuotaState((prev: Record<string, unknown>) => ({
            ...prev,
            [targetFile.name]: config.buildSuccessState(data),
          }));
          showNotification(
            t('auth_files.quota_refresh_success', { name: targetFile.name }),
            'success'
          );
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : t('common.unknown_error');
        const status = getStatusFromError(err);
        commitIfQuotaCacheCurrent(cacheGeneration, () => {
          updateQuotaState((prev: Record<string, unknown>) => ({
            ...prev,
            [targetFile.name]: config.buildErrorState(message, status),
          }));
          showNotification(
            t('auth_files.quota_refresh_failed', { name: targetFile.name, message }),
            'error'
          );
        });
      }
    },
    [disableControls, file, quota?.status, quotaType, showNotification, t, updateQuotaState]
  );

  const resetQuotaForFile = useCallback(() => {
    if (disableControls) return;
    if (isRuntimeOnlyAuthFile(file)) return;
    if (file.disabled) return;
    if (quota?.status === 'loading') return;
    if (resettingQuota) return;

    const config = getQuotaConfig(quotaType) as unknown as {
      resetQuota?: (file: AuthFileItem, t: TFunction) => Promise<unknown>;
      buildSuccessState: (data: unknown) => unknown;
    };
    const resetQuota = config.resetQuota;
    if (!resetQuota) return;

    showConfirmation({
      title: t('codex_quota.reset_confirm_title'),
      message: t('codex_quota.reset_confirm_message', { name: file.name }),
      confirmText: t('codex_quota.reset_confirm_button'),
      variant: 'primary',
      onConfirm: async () => {
        const cacheGeneration = captureQuotaCacheGeneration();
        setResettingQuota(true);
        try {
          const data = await resetQuota(file, t);
          commitIfQuotaCacheCurrent(cacheGeneration, () => {
            updateQuotaState((prev: Record<string, unknown>) => ({
              ...prev,
              [file.name]: config.buildSuccessState(data),
            }));
            showNotification(t('codex_quota.reset_success', { name: file.name }), 'success');
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : t('common.unknown_error');
          commitIfQuotaCacheCurrent(cacheGeneration, () => {
            showNotification(t('codex_quota.reset_failed', { name: file.name, message }), 'error');
          });
        } finally {
          setResettingQuota(false);
        }
      },
    });
  }, [
    disableControls,
    file,
    quota?.status,
    quotaType,
    resettingQuota,
    showConfirmation,
    showNotification,
    t,
    updateQuotaState,
  ]);

  const config = getQuotaConfig(quotaType) as unknown as {
    i18nPrefix: string;
    resetQuota?: (file: AuthFileItem, t: TFunction) => Promise<unknown>;
    canResetQuota?: (quota: unknown) => boolean;
    renderQuotaItems: (quota: unknown, t: TFunction, helpers: unknown) => unknown;
  };

  const handleAutoUseBankedResetToggle = useCallback(
    async (enabled: boolean) => {
      if (disableControls || file.disabled || autoUseUpdating) return;
      if (quotaType !== 'codex') return;
      const authIndex = readAuthIndex(file);
      if (!authIndex) {
        showNotification(t('codex_quota.missing_auth_index'), 'error');
        return;
      }
      const previous = autoUseBankedReset;
      setAutoUseBankedReset(enabled);
      setAutoUseUpdating(true);
      onAutoUseBankedResetChange?.(file.name, enabled);
      try {
        await authFilesApi.setAutoUseBankedReset(authIndex, enabled);
        showNotification(
          enabled
            ? t('codex_quota.auto_use_banked_reset_enabled', { name: file.name })
            : t('codex_quota.auto_use_banked_reset_disabled', { name: file.name }),
          'success'
        );
        // If enabling while already depleted, re-fetch with the flag forced on so
        // auto-consume does not race against a stale file prop still set to false.
        if (enabled) {
          void refreshQuotaForFile({ ...file, auto_use_banked_reset: true });
        }
      } catch (err: unknown) {
        setAutoUseBankedReset(previous);
        onAutoUseBankedResetChange?.(file.name, previous);
        const message = err instanceof Error ? err.message : t('common.unknown_error');
        showNotification(
          t('codex_quota.auto_use_banked_reset_failed', { name: file.name, message }),
          'error'
        );
      } finally {
        setAutoUseUpdating(false);
      }
    },
    [
      autoUseBankedReset,
      autoUseUpdating,
      disableControls,
      file,
      onAutoUseBankedResetChange,
      quotaType,
      refreshQuotaForFile,
      showNotification,
      t,
    ]
  );

  const quotaStatus = quota?.status ?? 'idle';
  const canRefreshQuota = !disableControls && !file.disabled && !resettingQuota;
  const canUseResetQuota = canRefreshQuota && quotaStatus !== 'loading';
  const showResetQuotaAction = quota !== undefined && Boolean(config.canResetQuota?.(quota));
  const showAutoUseToggle = quotaType === 'codex' && !isRuntimeOnlyAuthFile(file);
  const resetQuotaAction =
    config.resetQuota && showResetQuotaAction ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={styles.quotaResetCreditButton}
        onClick={() => resetQuotaForFile()}
        disabled={!canUseResetQuota}
        loading={resettingQuota}
        title={t('codex_quota.reset_button')}
        aria-label={t('codex_quota.reset_button')}
      >
        {!resettingQuota && <IconRefreshCw size={14} />}
        {t('codex_quota.reset_button')}
      </Button>
    ) : undefined;
  const autoUseToggleAction = showAutoUseToggle ? (
    <div className={styles.autoUseBankedResetToggle} title={t('codex_quota.auto_use_banked_reset_hint')}>
      <span className={styles.autoUseBankedResetLabel}>{t('codex_quota.auto_use_banked_reset_label')}</span>
      <ToggleSwitch
        ariaLabel={t('codex_quota.auto_use_banked_reset_label')}
        checked={autoUseBankedReset}
        disabled={disableControls || file.disabled || autoUseUpdating}
        onChange={(value) => {
          void handleAutoUseBankedResetToggle(value);
        }}
      />
    </div>
  ) : undefined;
  const quotaErrorMessage = resolveQuotaErrorMessage(
    t,
    quota?.errorStatus,
    quota?.error || t('common.unknown_error')
  );

  return (
    <div className={styles.quotaSection}>
      {quotaStatus === 'loading' ? (
        <div className={styles.quotaMessage}>{t(`${config.i18nPrefix}.loading`)}</div>
      ) : quotaStatus === 'idle' ? (
        <button
          type="button"
          className={`${styles.quotaMessage} ${styles.quotaMessageAction}`}
          onClick={() => void refreshQuotaForFile()}
          disabled={!canRefreshQuota}
        >
          {t(`${config.i18nPrefix}.idle`)}
        </button>
      ) : quotaStatus === 'error' ? (
        <div className={styles.quotaError}>
          {t(`${config.i18nPrefix}.load_failed`, {
            message: quotaErrorMessage,
          })}
        </div>
      ) : quota ? (
        (config.renderQuotaItems(quota, t, {
          styles,
          QuotaProgressBar,
        }) as ReactNode)
      ) : (
        <div className={styles.quotaMessage}>{t(`${config.i18nPrefix}.idle`)}</div>
      )}
      {(resetQuotaAction || autoUseToggleAction) && (
        <div className={styles.quotaCardActions}>
          {autoUseToggleAction}
          {resetQuotaAction}
        </div>
      )}
    </div>
  );
}
