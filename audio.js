// Each playback session owns only the mute change it made on its sending tab.
const sessions = new Map();
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'course-audio') return;
  const id = port.sender?.tab?.id;
  if (id == null || port.sender.frameId !== 0) return;
  const session = sessions.get(id) || { ports: new Set(), owned: false, queue: Promise.resolve() };
  sessions.set(id, session);
  session.ports.add(port);
  function sync() {
    session.queue = session.queue.then(async () => {
      const tab = await chrome.tabs.get(id);
      if (session.ports.size) {
        let muted = tab.mutedInfo?.muted;
        if (muted && tab.mutedInfo?.extensionId === chrome.runtime.id) session.owned = true;
        if (!muted) {
          muted = (await chrome.tabs.update(id, { muted: true })).mutedInfo?.muted;
          session.owned = !!muted;
        }
        for (const client of session.ports) client.postMessage({ muted });
      } else if (session.owned && tab.mutedInfo?.extensionId === chrome.runtime.id) {
        await chrome.tabs.update(id, { muted: false });
        session.owned = false;
      }
    }).catch(() => {}).finally(() => {
      if (!session.ports.size && sessions.get(id) === session && !session.owned) sessions.delete(id);
    });
  }
  port.onMessage.addListener(message => { if (message?.check === true) sync(); });
  port.onDisconnect.addListener(() => { session.ports.delete(port); sync(); });
  sync();
});
