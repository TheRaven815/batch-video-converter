import { SettingsPanel } from '../components/SettingsPanel';
import { useAppContext } from '../context/AppContext';
import { useI18n } from '../i18n';

export default function SettingsPage() {
  const { showToast } = useAppContext();
  const { t } = useI18n();
  return (
    <div className="form-container settings-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('settings.title')}</h1>
          <p className="page-subtitle">{t('settings.subtitle')}</p>
        </div>
      </div>
      <div className="form-panel">
        <SettingsPanel showToast={showToast} />
      </div>
    </div>
  );
}
