import React, { useState, useEffect } from 'react';
import { X, ShieldOff, Check, AlertCircle } from 'lucide-react';
import { UwalemiAccruedFine, UwalemiMember, UwalemiState } from '../../types/uwalemi';
import { calculateMemberFeeDebt } from '../../services/uwalemiService';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  member: UwalemiMember | null;
  state: UwalemiState;
  onSaveState: (state: UwalemiState) => Promise<boolean>;
}

const QUICK_REASONS = [
  'Alilipa ada mapema kabla ya mwezi kuanza, taarifa ilisahaulika kujazwa.',
  'Msamaha wa kamati / uongozi wa kikundi.',
  'Faini ilitolewa kimakosa kwenye mfumo.',
];

export const UwalemiWaiveFineModal: React.FC<Props> = ({
  isOpen,
  onClose,
  member,
  state,
  onSaveState,
}) => {
  const [waiveAmount, setWaiveAmount] = useState<string>('');
  const [reason, setReason] = useState<string>(QUICK_REASONS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const debtInfo = member ? calculateMemberFeeDebt(member, state) : null;
  const maxWaivable = debtInfo ? Math.max(0, debtInfo.lateFeePenalty) : 0;

  useEffect(() => {
    if (isOpen && member) {
      const d = calculateMemberFeeDebt(member, state);
      setWaiveAmount(String(Math.max(0, d.lateFeePenalty)));
      setReason(QUICK_REASONS[0]);
      setError(null);
    }
  }, [isOpen, member, state]);

  if (!isOpen || !member || !debtInfo) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Math.round(Number(waiveAmount));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError('Tafadhali weka kiasi sahihi cha faini unachotaka kusamehe.');
      return;
    }
    if (numericAmount > maxWaivable) {
      setError(`Kiasi hakiwezi kuzidi salio la faini (TZS ${maxWaivable.toLocaleString()}).`);
      return;
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('Tafadhali andika sababu ya kusamehe au kuondoa faini hii.');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const todayIso = new Date().toISOString().split('T')[0];
      const currentPeriod = todayIso.slice(0, 7);
      const existingList: UwalemiAccruedFine[] = [...(state.accruedFines || [])];
      const idx = existingList.findIndex(
        (af) =>
          (af.memberId === member.id || (member.memberNo && af.memberNo === member.memberNo)) &&
          af.fineType === 'ada_late_fee'
      );

      if (idx >= 0) {
        const current = existingList[idx];
        const prevWaived = Number(current.waivedAmount) || 0;
        const prevInPeriod = current.waivedPeriod === currentPeriod ? (Number(current.waivedInPeriodAmount) || 0) : 0;
        const paidAmt = Number(current.paidAmount) || 0;
        const currentAmount = Number(current.amount) || 0;
        const reducedAmount = Math.max(paidAmt, currentAmount - numericAmount);
        const remaining = Math.max(0, reducedAmount - paidAmt);
        existingList[idx] = {
          ...current,
          amount: reducedAmount,
          waivedAmount: prevWaived + numericAmount,
          waivedDate: todayIso,
          waivedPeriod: currentPeriod,
          waivedInPeriodAmount: prevInPeriod + numericAmount,
          waivedReason: cleanReason,
          status: remaining === 0 ? (paidAmt > 0 ? 'paid' : 'waived') : paidAmt > 0 ? 'partial' : 'unpaid',
        };
      } else {
        existingList.push({
          id: `accrued-fine-${member.id}-waived-${Date.now()}`,
          memberId: member.id,
          memberNo: member.memberNo,
          memberName: member.fullName,
          fineType: 'ada_late_fee',
          reason: 'Faini ya Kuchelewa Ada (>Miezi 3 kuanzia Juni 2026)',
          amount: 0,
          assessedDate: todayIso,
          paidAmount: 0,
          waivedAmount: numericAmount,
          waivedDate: todayIso,
          waivedPeriod: currentPeriod,
          waivedInPeriodAmount: numericAmount,
          waivedReason: cleanReason,
          status: 'waived',
        });
      }

      const ok = await onSaveState({
        ...state,
        accruedFines: existingList,
      });

      if (ok) {
        onClose();
      } else {
        setError('Imeshindikana kuhifadhi msamaha. Tafadhali jaribu tena.');
      }
    } catch {
      setError('Hitilafu imetokea wakati wa kuhifadhi. Tafadhali jaribu tena.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <ShieldOff className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Samehe / Ondoa Faini ya Ada</h3>
              <p className="text-[11px] text-slate-400">
                {member.fullName} ({member.memberNo})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-200 leading-relaxed flex gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Msamaha huu huondoa faini ya sasa <strong>bila kuhesabiwa kama pesa iliyolipwa</strong>. Ikiwa mwanachama atachelewa tena kuanzia tarehe 1 ya mwezi ujao, atatozwa faini mpya kama kawaida.
            </span>
          </div>

          {debtInfo.unpaidFromJuneCount > 3 && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 leading-relaxed flex gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>
                <strong>Tahadhari:</strong> Mwanachama huyu bado anaonekana anadaiwa miezi <strong>{debtInfo.unpaidFromJuneCount}</strong> kuanzia Juni 2026. Msamaha huu utaondoa faini kwa mwezi huu, lakini hakikisha umeingiza malipo yake ya ada hadi mwezi wa 9 ili isiongezeke tarehe 1 ya mwezi ujao.
              </span>
            </div>
          )}

          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <span className="text-slate-400">Salio la Sasa la Faini ya Ada:</span>
            <span className="font-bold text-rose-400 font-mono">
              TZS {maxWaivable.toLocaleString()}
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-300">
              Kiasi cha Kusamehe / Kuondoa (TZS)
            </label>
            <input
              type="number"
              min={1}
              max={maxWaivable}
              value={waiveAmount}
              onChange={(e) => setWaiveAmount(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:border-amber-500"
              required
            />
          </div>

          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-300">
              Sababu ya Msamaha / Kurekebisha
            </label>
            <div className="flex flex-wrap gap-1.5 pb-1">
              {QUICK_REASONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setReason(preset)}
                  className="text-[10px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer text-left"
                >
                  {preset}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Andika sababu hapa..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:border-amber-500"
              required
            />
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 font-medium">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
            >
              Ghairi
            </button>
            <button
              type="submit"
              disabled={saving || maxWaivable <= 0}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-lg shadow-amber-950/40"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Inahifadhi...' : 'Ondoa / Samehe Faini'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
