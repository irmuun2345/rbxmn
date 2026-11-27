// Owner only: the list of dashboard accounts, adding an admin and removing one.
//
// The panel is hidden for plain admins, but that is cosmetic — the server
// refuses these routes to anyone who is not the owner.

import { $, escapeHtml, showResult, setLoading } from '../common/dom.js';
import { request, jsonBody } from '../common/api.js';
import { confirmDialog } from './dialog.js';

const ROLE_LABEL = { owner: 'Эзэмшигч', admin: 'Админ' };

function render(admins, selfId) {
  $('admins-list').innerHTML = admins.map((admin) => {
    const removable = admin.role !== 'owner' && admin.id !== selfId;
    return `
      <div class="editable-row">
        <div>
          <strong>${escapeHtml(admin.username)}${admin.id === selfId ? ' (та)' : ''}</strong>
          <small>${escapeHtml(ROLE_LABEL[admin.role] || admin.role)}</small>
        </div>
        ${removable ? `<div class="action-buttons">
          <button class="btn btn-danger btn-sm" type="button"
                  data-remove-admin="${Number(admin.id)}"
                  data-admin-name="${escapeHtml(admin.username)}">Хасах</button>
        </div>` : ''}
      </div>`;
  }).join('');
}

export async function loadAdmins() {
  try {
    const data = await request('/admin/admins', undefined, 'Админуудын жагсаалт авч чадсангүй.');
    render(data.admins, data.selfId);
  } catch (error) {
    showResult($('admins-result'), error.message, true);
  }
}

export function initAdmins() {
  $('admin-create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = event.submitter;
    setLoading(button, true, 'Нэмж байна…');
    try {
      const username = $('new-admin-username').value.trim();
      await request('/admin/admins', jsonBody('POST', {
        username,
        password: $('new-admin-password').value
      }), 'Админ үүсгэж чадсангүй.');
      // Clears the password out of the DOM as well as the name.
      form.reset();
      showResult($('admins-result'), `«${username}» админ нэмэгдлээ.`);
      await loadAdmins();
    } catch (error) {
      showResult($('admins-result'), error.message, true);
    } finally {
      setLoading(button, false);
    }
  });

  $('admins-list').addEventListener('click', async (event) => {
    const remove = event.target.closest('[data-remove-admin]');
    if (!remove) return;

    const name = remove.dataset.adminName;
    const confirmed = await confirmDialog(
      'Админ хасах',
      `«${name}» аккаунт устгагдаж, нэвтэрсэн бол шууд гарна. Энэ үйлдлийг буцаах боломжгүй.`,
      { confirmLabel: 'Хасах', danger: true }
    );
    if (!confirmed) return;

    try {
      await request(`/admin/admins/${remove.dataset.removeAdmin}`, { method: 'DELETE' }, 'Админ устгаж чадсангүй.');
      showResult($('admins-result'), `«${name}» хасагдлаа.`);
      await loadAdmins();
    } catch (error) {
      showResult($('admins-result'), error.message, true);
    }
  });
}
