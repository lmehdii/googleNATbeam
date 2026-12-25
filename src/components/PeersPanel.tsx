import React from 'react';
import { pathLabel } from '../core/protocol';
import type { BlockedReason, PeerInfo } from '../core/types';

interface PeersPanelProps {
  peers: PeerInfo[];
  isHost: boolean;
  blockedReason: BlockedReason;
  onAcceptPeer: (peerId: string) => void;
  onDeclinePeer: (peerId: string) => void;
  onDisconnectPeer: (peerId: string) => void;
}

export const PeersPanel: React.FC<PeersPanelProps> = ({
  peers,
  isHost,
  blockedReason,
  onAcceptPeer,
  onDeclinePeer,
  onDisconnectPeer,
}) => {
  const verifiedPeers = peers.filter((p) => p.verified);
  const handshakingCount = peers.length - verifiedPeers.length;
  const approvedCount = verifiedPeers.filter((p) => p.admission === 'approved').length;

  return (
    <section
      aria-label="Connected peers"
      className="rounded-2xl border border-line bg-surface p-5"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">Connected Peers</h2>
        <span className="font-mono text-xs text-ink-tertiary tabular-nums">
          {approvedCount}
        </span>
      </div>

      {verifiedPeers.length === 0 ? (
        <p className="text-xs leading-relaxed text-ink-tertiary">
          {blockedReason
            ? 'Disconnected from this room.'
            : handshakingCount > 0
              ? 'Verifying peer key… Identity and path appear once approved.'
              : 'No verified peer connected yet. Identity, path, and verification words appear only after key verification.'}
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {verifiedPeers.map((peer) => {
            const sasLabel =
              peer.sasWords && peer.sasWords.length >= 4
                ? `${peer.sasWords[0]}-${peer.sasWords[1]}-${peer.sasWords[2]}-${peer.sasWords[3]}`
                : peer.sasWords && peer.sasWords.length >= 2
                  ? peer.sasWords.join('-')
                  : null;

            if (peer.admission === 'pending') {
              if (isHost) {
                return (
                  <li
                    key={peer.id}
                    className="my-1 rounded-xl border border-brand/25 bg-brand-soft p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {peer.name} wants to join
                      </span>
                      <span className="text-xs font-medium text-warn">Pending</span>
                    </div>
                    <p className="mt-1 text-xs text-ink-secondary">
                      Key verified · approve to enable files and shared clipboard.
                    </p>
                    {sasLabel && (
                      <p className="mt-1.5 font-mono text-xs font-semibold text-ink">
                        Verify: {sasLabel}
                      </p>
                    )}
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onAcceptPeer(peer.id)}
                        className="min-h-[38px] rounded-lg bg-brand px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-hover whitespace-nowrap cursor-pointer"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeclinePeer(peer.id)}
                        className="min-h-[38px] rounded-lg border border-line bg-surface px-3.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-bad/30 hover:bg-bad-soft hover:text-bad whitespace-nowrap cursor-pointer"
                      >
                        Decline
                      </button>
                    </div>
                  </li>
                );
              }
              return (
                <li key={peer.id} className="py-3 first:pt-1 last:pb-1">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-ink-secondary">Host found</span>
                    <span className="text-xs font-medium text-warn">Awaiting approval</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-tertiary">
                    Waiting for the host to accept your request.
                  </p>
                  {sasLabel && (
                    <p className="mt-1.5 font-mono text-xs font-semibold text-ink">
                      Verify: {sasLabel}
                    </p>
                  )}
                  <div className="mt-2.5 flex justify-end">
                    <button
                      type="button"
                      onClick={() => onDisconnectPeer(peer.id)}
                      className="min-h-[34px] rounded-lg border border-line bg-surface px-3 text-xs font-semibold text-ink-secondary hover:border-bad/30 hover:bg-bad-soft hover:text-bad cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </li>
              );
            }

            const devLabel =
              peer.deviceType === 'mobile'
                ? 'Phone'
                : peer.deviceType === 'tablet'
                  ? 'Tablet'
                  : 'Desktop';
            const endpoint = peer.remoteIp
              ? `${peer.remoteIp.includes(':') ? `[${peer.remoteIp}]` : peer.remoteIp}${
                  peer.remotePort ? `:${peer.remotePort}` : ''
                }${peer.protocol ? ` · ${peer.protocol}` : ''}`
              : null;

            return (
              <li key={peer.id} className="py-3 first:pt-1 last:pb-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">
                    {peer.name}
                    {peer.remoteIsHost ? ' (Host)' : ''}
                  </span>
                  <span className="text-xs font-semibold text-ok">Approved</span>
                </div>

                <dl className="mt-2 space-y-1 text-xs">
                  {sasLabel && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-ink-tertiary">Verify</dt>
                      <dd className="text-right font-mono font-semibold text-ink">
                        {sasLabel}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <dt className="text-ink-tertiary">Device</dt>
                    <dd className="text-right font-mono text-ink-secondary">
                      {devLabel} · {peer.os} · {peer.browser}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-ink-tertiary">Path</dt>
                    <dd className="text-right font-mono text-ink-secondary">
                      {pathLabel(peer.candidateType, peer.transport)}
                    </dd>
                  </div>
                  {endpoint && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-ink-tertiary">Endpoint</dt>
                      <dd className="break-all text-right font-mono text-ink-secondary tabular-nums">
                        {endpoint}
                      </dd>
                    </div>
                  )}
                  {peer.rttMs !== null && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-ink-tertiary">Latency</dt>
                      <dd className="text-right font-mono text-ink-secondary tabular-nums">
                        {peer.rttMs} ms
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onDisconnectPeer(peer.id)}
                    className="min-h-[36px] rounded-lg border border-line bg-surface px-3 text-xs font-semibold text-ink-secondary transition-colors hover:border-bad/30 hover:bg-bad-soft hover:text-bad whitespace-nowrap cursor-pointer"
                  >
                    Disconnect
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
