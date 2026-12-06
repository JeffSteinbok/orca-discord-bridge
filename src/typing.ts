type TypingChannel = { id: string; sendTyping: () => Promise<void> };

export function typingIndicators(timeoutMs: number) {
  type State = { pending: number; cancel?: () => void };
  const channels = new Map<string, State>();

  function stop(id: string) {
    channels.get(id)?.cancel?.();
    channels.delete(id);
  }

  // Register before forwarding so a fast reply can cancel even a pending start.
  function track(channel: TypingChannel) {
    const { id } = channel;
    const state = channels.get(id) ?? { pending: 0 };
    channels.set(id, state);
    state.pending++;
    return (forwarded: boolean) => {
      if (channels.get(id) !== state) return;
      state.pending--;
      if (!forwarded) {
        if (!state.pending && !state.cancel) channels.delete(id);
        return;
      }

      state.cancel?.();
      const end = () => {
        cancel();
        delete state.cancel;
        if (!state.pending) channels.delete(id);
      };
      const refresh = async () => {
        try {
          await channel.sendTyping();
        } catch {
          if (channels.get(id) !== state || state.cancel !== cancel) return;
          end();
          console.error('Could not send Discord typing indicator for channel', id);
        }
      };
      const interval = setInterval(() => void refresh(), 8_000).unref();
      const timeout = setTimeout(end, timeoutMs).unref();
      const cancel = () => {
        clearInterval(interval);
        clearTimeout(timeout);
      };
      state.cancel = cancel;
      void refresh();
    };
  }

  return { track, stop };
}
