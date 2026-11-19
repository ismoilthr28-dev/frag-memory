const form = document.querySelector('#search-form');
const button = document.querySelector('#search-button');
const statusBox = document.querySelector('#status');
const statusText = document.querySelector('#status-text');
const template = document.querySelector('#opponent-template');
const defaultNickname = 'zuXXXra';

function setStatus(message, mode='') {
  statusBox.className = `status${mode ? ` ${mode}` : ''}`;
  statusText.textContent = message;
}
function escapeUrl(value, fallback='https://www.faceit.com/en') {
  try { const url = new URL(value || fallback, 'https://www.faceit.com'); return /^https?:$/.test(url.protocol) ? url.href.replace('{lang}', 'en') : fallback; }
  catch { return fallback; }
}
function prettyDate(seconds) {
  if (!seconds) return '—';
  return new Intl.DateTimeFormat('ru-RU', {day:'2-digit',month:'short',year:'2-digit'}).format(new Date(seconds*1000)).replace(' г.','');
}
function render(data) {
  const {profile, opponents, recentLosses} = data;
  document.querySelector('#profile-name').textContent = profile.nickname;
  document.querySelector('#profile-meta').textContent = [profile.country, profile.level ? `ур. ${profile.level}` : '', profile.elo ? `${profile.elo} ELO` : ''].filter(Boolean).join(' · ') || 'FACEIT профиль';
  document.querySelector('#profile-link').href = escapeUrl(profile.url, `https://www.faceit.com/en/players/${encodeURIComponent(profile.nickname)}`);
  const avatar = document.querySelector('#avatar');
  const fallback = document.querySelector('#avatar-fallback');
  fallback.textContent = (profile.nickname || 'F').slice(0,1).toUpperCase();
  if (profile.avatar) { avatar.src = profile.avatar; avatar.hidden = false; fallback.hidden = true; avatar.onerror = () => { avatar.hidden=true; fallback.hidden=false; }; }
  else { avatar.hidden = true; fallback.hidden = false; }
  document.querySelector('#loss-count').textContent = data.losses;
  document.querySelector('#opponent-count').textContent = opponents.length;
  document.querySelector('#match-count').textContent = data.analyzed;
  document.querySelector('#match-detail').textContent = `${data.wins} побед · ${data.losses} поражений`;
  document.querySelector('#top-name').textContent = opponents[0]?.nickname || '—';
  document.querySelector('#top-detail').textContent = opponents[0] ? `${opponents[0].losses} ${opponents[0].losses === 1 ? 'поражение' : opponents[0].losses < 5 ? 'поражения' : 'поражений'} с ним` : 'повторных встреч в поражениях нет';

  const body = document.querySelector('#opponents-body');
  body.replaceChildren();
  if (!opponents.length) {
    const row = document.createElement('tr'); row.className='placeholder-row';
    const cell = document.createElement('td'); cell.colSpan=6; cell.textContent=data.analyzed ? 'Повторных соперников в проигранных матчах не найдено.' : 'Нет матчей, которые удалось уверенно классифицировать.';
    row.append(cell); body.append(row);
  } else {
    opponents.forEach((player, index) => {
      const fragment = template.content.cloneNode(true);
      fragment.querySelector('.rank').textContent=String(index+1).padStart(2,'0');
      const avatar = fragment.querySelector('.player-avatar');
      const initial = fragment.querySelector('.player-initial');
      initial.textContent=(player.nickname || '?').slice(0,1).toUpperCase();
      if (player.avatar) { avatar.src=player.avatar; avatar.hidden=false; initial.hidden=true; avatar.onerror=()=>{avatar.hidden=true;initial.hidden=false;}; }
      const name = fragment.querySelector('.player-name'); name.textContent=player.nickname; name.href=escapeUrl(player.faceitUrl,`https://www.faceit.com/en/players/${encodeURIComponent(player.nickname)}`);
      fragment.querySelector('.level-cell').textContent=player.level ? `LVL ${player.level}` : '—';
      fragment.querySelector('.loss-badge').textContent=player.losses;
      fragment.querySelector('.date-cell').textContent=prettyDate(player.lastLostAt);
      body.append(fragment);
    });
  }
  const recent = document.querySelector('#recent-list'); recent.replaceChildren();
  if (!recentLosses.length) { const empty=document.createElement('div'); empty.className='empty-recent'; empty.textContent='В выбранном периоде нет поражений, доступных для показа.'; recent.append(empty); }
  else recentLosses.slice(0,4).forEach(match => {
    const link=document.createElement('a'); link.className='recent-card'; link.href=escapeUrl(match.href,`https://www.faceit.com/en/cs2/room/${encodeURIComponent(match.id)}`); link.target='_blank'; link.rel='noreferrer';
    const top=document.createElement('div'); top.className='recent-card-top';
    const date=document.createElement('span'); date.textContent=prettyDate(match.date);
    const id=document.createElement('span'); id.textContent=match.id ? `#${match.id.slice(0,8)}` : 'CS2'; top.append(date,id);
    const title=document.createElement('div'); title.className='recent-card-title'; title.textContent=match.competition || 'Матч FACEIT';
    const bottom=document.createElement('div'); bottom.className='recent-card-bottom';
    const tag=document.createElement('span'); tag.textContent='ПОРАЖЕНИЕ'; const arrow=document.createElement('b'); arrow.textContent='ОТКРЫТЬ ↗'; bottom.append(tag,arrow);
    link.append(top,title,bottom); recent.append(link);
  });
  const periodLabel = data.days === 'all' ? 'за всю историю' : `за последние ${data.days} дней`;
  setStatus(`Готово: ${profile.nickname} · ${data.fetched} матчей просмотрено ${periodLabel}.${data.capped ? ' Достигнут лимит FACEIT API в 1000 матчей.' : ''}${data.skipped ? ` ${data.skipped} матчей пропущено из-за неполных данных.` : ''}`, 'success');
}

async function analyze() {
  const nickname = document.querySelector('#nickname').value.trim() || defaultNickname;
  const days = document.querySelector('#period').value;
  button.disabled=true; button.querySelector('span').textContent='СЧИТАЮ…'; setStatus('Запрашиваю публичную историю матчей…', 'loading');
  document.querySelector('#opponents-body').innerHTML='<tr class="placeholder-row"><td colspan="6"><span class="loader"></span><span>Собираем список соперников…</span></td></tr>';
  try {
    const response=await fetch(`/api/analyze?nickname=${encodeURIComponent(nickname)}&days=${encodeURIComponent(days)}`,{headers:{Accept:'application/json'}});
    const data=await response.json(); if(!response.ok) throw new Error(data.error || 'Не удалось загрузить историю.');
    render(data);
  } catch(error) {
    setStatus(error.message || 'Ошибка соединения с сервером.', 'error');
    const body=document.querySelector('#opponents-body'); body.replaceChildren();
    const row=document.createElement('tr'); row.className='placeholder-row'; const cell=document.createElement('td'); cell.colSpan=6; cell.textContent='Данные появятся здесь после настройки API-ключа и повторного запуска.'; row.append(cell); body.append(row);
    document.querySelector('#loss-count').textContent='—'; document.querySelector('#opponent-count').textContent='—'; document.querySelector('#match-count').textContent='—'; document.querySelector('#top-name').textContent='—';
  } finally { button.disabled=false; button.querySelector('span').textContent='НАЙТИ ИМЕНА'; }
}
form.addEventListener('submit',event=>{event.preventDefault();analyze();});
analyze();
