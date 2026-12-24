import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import axios from 'axios';

const isPodYes = (status) => status === 'COLLECTED' || status === 'VERIFIED';

const STATUS_BADGE = {
  PENDING: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  READY_FOR_DISPATCH: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  DISPATCHED: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  IN_TRANSIT: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30',
  ARRIVED: 'bg-purple-500/10 text-purple-300 border-purple-500/30',
  DELIVERED: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
};

const PERIOD_LABELS = {
  day: 'Today',
  yesterday: 'Yesterday',
  '10days': 'Last 10 Days',
  '15days': 'Last 15 Days',
  month: 'Last 30 Days',
  year: 'Last 12 Months'
};

const formatShortDate = (value) => {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata'
  });
};

const formatDateTime = (value) => {
  if (!value) return '';
  const dt = new Date(value);
  return `${dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })}, ${dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase()}`;
};

const PodTracker = () => {
  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [timeRange, setTimeRange] = useState('month');
  const [vehicleFilter, setVehicleFilter] = useState('ALL');
  const [consigneeFilter, setConsigneeFilter] = useState('ALL');
  const [podFilter, setPodFilter] = useState('ALL'); // 'ALL' | 'NO' | 'YES'
  const [searchQuery, setSearchQuery] = useState('');

  const [collapsedVehicles, setCollapsedVehicles] = useState({});
  const [savingMap, setSavingMap] = useState({}); // trackingNumber or vehicleKey -> boolean
  const [remarkDrafts, setRemarkDrafts] = useState({}); // trackingNumber -> string

  const refreshTimerRef = useRef(null);
  const toastTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3000);
  }, []);

  const fetchShipments = useCallback(async (isManual = false) => {
    const startTime = Date.now();
    if (isManual) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get(`/api/shipments?timeRange=${timeRange}`, {
        params: { _t: Date.now() },
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      const list = res.data.shipments || [];
      setShipments(list);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error loading shipments for POD tracker:', err);
      setError(err.response?.data?.message || 'Failed to load shipments for POD tracking.');
    } finally {
      if (isManual) {
        const remaining = Math.max(0, 400 - (Date.now() - startTime));
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = setTimeout(() => setRefreshing(false), remaining);
      } else {
        setLoading(false);
      }
    }
  }, [timeRange]);

  useEffect(() => {
    fetchShipments(false);
  }, [fetchShipments]);

  const vehicleOptions = useMemo(() => {
    const set = new Set();
    shipments.forEach((s) => {
      const v = s.logistics?.transport?.vehicleNumber?.trim();
      if (v) set.add(v.toUpperCase());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [shipments]);

  const consigneeOptions = useMemo(() => {
    const set = new Set();
    shipments.forEach((s) => {
      const name = s.logistics?.receiver?.name?.trim();
      if (name) set.add(name);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [shipments]);

  useEffect(() => {
    if (vehicleFilter !== 'ALL' && !vehicleOptions.includes(vehicleFilter)) {
      setVehicleFilter('ALL');
    }
  }, [vehicleOptions, vehicleFilter]);

  useEffect(() => {
    if (consigneeFilter !== 'ALL' && !consigneeOptions.includes(consigneeFilter)) {
      setConsigneeFilter('ALL');
    }
  }, [consigneeOptions, consigneeFilter]);

  const filteredShipments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shipments.filter((ship) => {
      const vNum = (ship.logistics?.transport?.vehicleNumber || '').trim().toUpperCase();
      const receiver = (ship.logistics?.receiver?.name || '').trim();
      const driver = (ship.logistics?.transport?.driverName || '').trim();
      const lr = (ship.trackingNumber || '').trim();
      const collected = isPodYes(ship.podStatus);

      if (vehicleFilter !== 'ALL' && vNum !== vehicleFilter) return false;
      if (consigneeFilter !== 'ALL' && receiver.toLowerCase() !== consigneeFilter.toLowerCase()) return false;
      if (podFilter === 'YES' && !collected) return false;
      if (podFilter === 'NO' && collected) return false;
      if (q) {
        const hay = `${lr} ${vNum} ${driver} ${receiver}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [shipments, vehicleFilter, consigneeFilter, podFilter, searchQuery]);

  const vehicleGroups = useMemo(() => {
    const map = new Map();
    filteredShipments.forEach((ship) => {
      const rawV = (ship.logistics?.transport?.vehicleNumber || '').trim().toUpperCase();
      const key = rawV || 'UNASSIGNED';
      if (!map.has(key)) {
        map.set(key, {
          vehicleNumber: key,
          driverName: ship.logistics?.transport?.driverName || '',
          driverPhone: ship.logistics?.transport?.driverPhone || '',
          items: [],
          yesCount: 0,
          noCount: 0
        });
      }
      const group = map.get(key);
      if (!group.driverName && ship.logistics?.transport?.driverName) {
        group.driverName = ship.logistics.transport.driverName;
      }
      if (!group.driverPhone && ship.logistics?.transport?.driverPhone) {
        group.driverPhone = ship.logistics.transport.driverPhone;
      }
      group.items.push(ship);
      if (isPodYes(ship.podStatus)) group.yesCount += 1;
      else group.noCount += 1;
    });
    return Array.from(map.values()).sort((a, b) => {
      if (a.vehicleNumber === 'UNASSIGNED') return 1;
      if (b.vehicleNumber === 'UNASSIGNED') return -1;
      return b.noCount - a.noCount || a.vehicleNumber.localeCompare(b.vehicleNumber);
    });
  }, [filteredShipments]);

  const summary = useMemo(() => {
    const total = filteredShipments.length;
    const yes = filteredShipments.filter((s) => isPodYes(s.podStatus)).length;
    const no = total - yes;
    const pct = total > 0 ? Math.round((yes / total) * 100) : 0;
    return { total, yes, no, pct };
  }, [filteredShipments]);

  const handleTogglePod = async (ship, collected, customRemarks) => {
    const lr = ship.trackingNumber;
    const remarksToSend =
      customRemarks !== undefined
        ? customRemarks
        : remarkDrafts[lr] !== undefined
        ? remarkDrafts[lr]
        : ship.podRemarks || '';

    setSavingMap((prev) => ({ ...prev, [lr]: true }));
    setError('');
    try {
      const token = localStorage.getItem('token');
      const res = await axios.patch(
        `/api/shipments/${encodeURIComponent(lr)}/pod`,
        { collected, remarks: remarksToSend },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      const updated = res.data.shipment;
      setShipments((prev) =>
        prev.map((item) =>
          item.trackingNumber === lr
            ? {
                ...item,
                podStatus: updated.podStatus,
                podCollectedAt: updated.podCollectedAt,
                podCollectedBy: updated.podCollectedBy,
                podRemarks: updated.podRemarks
              }
            : item
        )
      );
      setRemarkDrafts((prev) => {
        const next = { ...prev };
        delete next[lr];
        return next;
      });
      showToast(`${lr}: POD marked ${collected ? 'Yes' : 'No'}`);
    } catch (err) {
      console.error('Failed to update POD:', err);
      setError(err.response?.data?.message || `Failed to update POD for ${lr}.`);
    } finally {
      setSavingMap((prev) => ({ ...prev, [lr]: false }));
    }
  };

  const handleSaveRemarks = async (ship) => {
    const lr = ship.trackingNumber;
    const draft = remarkDrafts[lr];
    if (draft === undefined) return;
    await handleTogglePod(ship, isPodYes(ship.podStatus), draft);
  };

  const handleBulkVehiclePod = async (group, collected) => {
    const vKey = `BULK__${group.vehicleNumber}`;
    if (!collected && !window.confirm(`Mark all ${group.items.length} LR(s) for ${group.vehicleNumber} as POD No (Pending)?`)) {
      return;
    }
    setSavingMap((prev) => ({ ...prev, [vKey]: true }));
    setError('');
    try {
      const token = localStorage.getItem('token');
      const trackingNumbers = group.items.map((i) => i.trackingNumber);
      await axios.patch(
        '/api/shipments/pod/bulk',
        { trackingNumbers, collected },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      await fetchShipments(false);
      showToast(`${group.vehicleNumber}: all ${trackingNumbers.length} LR(s) marked POD ${collected ? 'Yes' : 'No'}`);
    } catch (err) {
      console.error('Failed to bulk update POD:', err);
      setError(err.response?.data?.message || `Failed to bulk update POD for ${group.vehicleNumber}.`);
    } finally {
      setSavingMap((prev) => ({ ...prev, [vKey]: false }));
    }
  };

  const toggleVehicleCollapse = (vehicleNumber) => {
    setCollapsedVehicles((prev) => ({ ...prev, [vehicleNumber]: !prev[vehicleNumber] }));
  };

  return (
    <div className="bg-[#0d1321]/95 border border-slate-700/70 rounded-2xl shadow-2xl overflow-hidden">
      {/* Accent bar */}
      <div className="h-1 w-full bg-gradient-to-r from-violet-500 via-cyan-400 to-emerald-400" />

      <div className="p-4 sm:p-6">
        {/* Header */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-800/90">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-gradient-to-br from-violet-500/20 to-cyan-500/15 border border-violet-500/30 text-violet-300 shrink-0">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-xl font-bold text-white tracking-tight">POD Tracker</h2>
                <span className="bg-violet-500/15 border border-violet-500/30 text-[11px] font-bold text-violet-200 px-2.5 py-0.5 rounded-full">
                  {filteredShipments.length} LRs · {vehicleGroups.length} {vehicleGroups.length === 1 ? 'vehicle' : 'vehicles'}
                </span>
                <span className="bg-slate-800/90 border border-slate-700 text-[11px] font-medium text-slate-300 px-2.5 py-0.5 rounded-full">
                  {PERIOD_LABELS[timeRange] || 'Last 30 Days'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Mark POD Collected (<span className="text-emerald-300 font-semibold">Yes</span> / <span className="text-amber-300 font-semibold">No</span>) per LR or bulk-update an entire vehicle.
                {lastUpdated && (
                  <span className="text-slate-500 ml-2">
                    · Updated {lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).toUpperCase()}
                  </span>
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchShipments(true)}
            disabled={loading || refreshing}
            className="self-start lg:self-auto bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border border-slate-700 text-xs font-semibold px-3.5 py-2.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <svg className={`w-3.5 h-3.5 ${loading || refreshing ? 'animate-spin text-cyan-400' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 my-5">
          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5">
            <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">Total LRs</p>
            <p className="text-2xl font-bold text-white mt-0.5 tabular-nums">{summary.total}</p>
          </div>
          <div className="rounded-xl bg-[#090d16]/80 border border-emerald-500/20 px-4 py-3.5">
            <p className="text-[10px] uppercase tracking-wider font-semibold text-emerald-400/90">POD Yes</p>
            <p className="text-2xl font-bold text-emerald-300 mt-0.5 tabular-nums">{summary.yes}</p>
          </div>
          <div className="rounded-xl bg-[#090d16]/80 border border-amber-500/20 px-4 py-3.5">
            <p className="text-[10px] uppercase tracking-wider font-semibold text-amber-400/90">POD No</p>
            <p className="text-2xl font-bold text-amber-300 mt-0.5 tabular-nums">{summary.no}</p>
          </div>
          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5">
            <div className="flex items-center justify-between">
              <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">Collection Rate</p>
              <span className="text-xs font-bold text-cyan-300 tabular-nums">{summary.pct}%</span>
            </div>
            <div className="w-full h-2 bg-slate-800 rounded-full mt-2.5 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-300"
                style={{ width: `${summary.pct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 mb-5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search LR #, vehicle, driver..."
            className="bg-[#090d16] border border-slate-700 hover:border-slate-500 focus:border-cyan-400 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none transition"
          />

          <select
            value={vehicleFilter}
            onChange={(e) => setVehicleFilter(e.target.value)}
            aria-label="Filter by Vehicle Number"
            className="bg-[#090d16] border border-slate-700 hover:border-slate-500 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-100 focus:outline-none cursor-pointer transition"
          >
            <option value="ALL">All Vehicles</option>
            {vehicleOptions.map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>

          <select
            value={consigneeFilter}
            onChange={(e) => setConsigneeFilter(e.target.value)}
            aria-label="Filter by Consignee"
            className="bg-[#090d16] border border-slate-700 hover:border-slate-500 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-100 focus:outline-none cursor-pointer transition"
          >
            <option value="ALL">All Consignees</option>
            {consigneeOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select
            value={podFilter}
            onChange={(e) => setPodFilter(e.target.value)}
            aria-label="Filter by POD Status"
            className="bg-[#090d16] border border-slate-700 hover:border-slate-500 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-100 focus:outline-none cursor-pointer transition"
          >
            <option value="ALL">POD: All</option>
            <option value="NO">POD: No</option>
            <option value="YES">POD: Yes</option>
          </select>

          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value)}
            aria-label="Filter by time range"
            className="bg-[#090d16] border border-slate-700 hover:border-slate-500 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-100 focus:outline-none cursor-pointer transition"
          >
            <option value="day">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="10days">Last 10 Days</option>
            <option value="15days">Last 15 Days</option>
            <option value="month">Month</option>
            <option value="year">Year</option>
          </select>
        </div>

        {/* Toast & Error */}
        {toast && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center gap-2">
            <span>✓</span> {toast}
          </div>
        )}
        {error && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
            {error}
          </div>
        )}

        {/* Vehicle Cards */}
        {loading && shipments.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-[#090d16]/60 py-16 text-center text-slate-400 text-sm">
            <div className="inline-block w-6 h-6 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin mb-3" />
            <p>Loading vehicles and LRs…</p>
          </div>
        ) : vehicleGroups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 bg-[#090d16]/50 py-16 text-center text-slate-400">
            <p className="text-sm font-medium text-slate-300">No matching vehicles or LRs found</p>
            <p className="text-xs text-slate-500 mt-1">Try changing the time range, POD status, or search filter.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {vehicleGroups.map((group) => {
              const isCollapsed = !!collapsedVehicles[group.vehicleNumber];
              const isBulkSaving = !!savingMap[`BULK__${group.vehicleNumber}`];
              const allYes = group.noCount === 0 && group.yesCount > 0;
              const allNo = group.yesCount === 0 && group.noCount > 0;

              return (
                <div
                  key={group.vehicleNumber}
                  className="rounded-xl border border-slate-800 bg-[#090d16]/70 overflow-hidden"
                >
                  {/* Vehicle Header */}
                  <div className="px-4 py-3.5 bg-slate-900/80 border-b border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleVehicleCollapse(group.vehicleNumber)}
                      className="flex items-center gap-3 text-left bg-transparent border-0 p-0 cursor-pointer"
                    >
                      <svg
                        className={`w-4 h-4 text-slate-400 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                      <span className="font-mono text-sm font-black text-white bg-slate-800 border border-slate-700 px-3 py-1 rounded-lg tracking-wider">
                        {group.vehicleNumber}
                      </span>
                      <div className="text-xs">
                        <span className="text-slate-200 font-medium">{group.driverName || 'No Driver'}</span>
                        {group.driverPhone && (
                          <span className="text-slate-500 ml-1.5 tabular-nums">· {group.driverPhone}</span>
                        )}
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full border ${
                          allYes
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        {group.yesCount} / {group.items.length} POD Yes
                      </span>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBulkSaving || allYes}
                        onClick={() => handleBulkVehiclePod(group, true)}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        {isBulkSaving ? 'Saving...' : 'Mark All Yes'}
                      </button>
                      <button
                        type="button"
                        disabled={isBulkSaving || allNo}
                        onClick={() => handleBulkVehiclePod(group, false)}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        Mark All No
                      </button>
                    </div>
                  </div>

                  {/* LR Rows */}
                  {!isCollapsed && (
                    <div className="overflow-x-auto custom-scrollbar">
                      <table className="w-full text-left border-collapse min-w-[820px]">
                        <thead>
                          <tr className="bg-[#0b101b] border-b border-slate-800/80 text-[10px] font-bold uppercase tracking-widest text-slate-400">
                            <th className="py-2.5 px-3 whitespace-nowrap">Date</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">LR Number</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">Consignee</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">Route</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">Status</th>
                            <th className="py-2.5 px-2.5 text-center whitespace-nowrap">POD</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">Remarks</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Collected Info</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 text-xs">
                          {group.items.map((ship) => {
                            const lr = ship.trackingNumber;
                            const collected = isPodYes(ship.podStatus);
                            const isSaving = !!savingMap[lr];
                            const currentRemark = remarkDrafts[lr] !== undefined ? remarkDrafts[lr] : (ship.podRemarks || '');
                            const isDirty = remarkDrafts[lr] !== undefined && remarkDrafts[lr] !== (ship.podRemarks || '');

                            return (
                              <tr key={ship._id} className="hover:bg-cyan-500/[0.03] transition-colors">
                                <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                                  {formatShortDate(ship.metadata?.createdAt)}
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  <span className="font-mono text-cyan-300 font-bold tracking-wide">{lr}</span>
                                </td>
                                <td className="py-2.5 px-2.5 text-white font-medium whitespace-nowrap">
                                  {ship.logistics?.receiver?.name || '—'}
                                </td>
                                <td className="py-2.5 px-2.5 text-slate-300 whitespace-nowrap">
                                  {ship.logistics?.transport?.origin || '—'}
                                  <span className="text-cyan-400 mx-1">→</span>
                                  {ship.logistics?.transport?.destination || '—'}
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  <span className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${STATUS_BADGE[ship.status] || 'bg-slate-700/30 text-slate-300 border-slate-600/40'}`}>
                                    {(ship.status || '').replace(/_/g, ' ')}
                                  </span>
                                </td>
                                <td className="py-2.5 px-2.5 text-center whitespace-nowrap">
                                  <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden bg-slate-900">
                                    <button
                                      type="button"
                                      disabled={isSaving}
                                      onClick={() => !collected && handleTogglePod(ship, true)}
                                      className={`px-2.5 py-1 text-[11px] font-bold cursor-pointer transition disabled:cursor-wait ${
                                        collected
                                          ? 'bg-emerald-500/25 text-emerald-200 border-r border-emerald-500/30'
                                          : 'text-slate-400 hover:text-emerald-300 hover:bg-emerald-500/10 border-r border-slate-700'
                                      }`}
                                    >
                                      Yes
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isSaving}
                                      onClick={() => collected && handleTogglePod(ship, false)}
                                      className={`px-2.5 py-1 text-[11px] font-bold cursor-pointer transition disabled:cursor-wait ${
                                        !collected
                                          ? 'bg-amber-500/25 text-amber-200'
                                          : 'text-slate-400 hover:text-amber-300 hover:bg-amber-500/10'
                                      }`}
                                    >
                                      No
                                    </button>
                                  </div>
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={currentRemark}
                                      onChange={(e) => setRemarkDrafts((prev) => ({ ...prev, [lr]: e.target.value }))}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' && isDirty) handleSaveRemarks(ship);
                                      }}
                                      placeholder="Add note..."
                                      className="w-32 bg-[#0b101b] border border-slate-700 focus:border-cyan-400 rounded-md px-2 py-1 text-[11px] text-slate-100 placeholder-slate-600 focus:outline-none"
                                    />
                                    {isDirty && (
                                      <button
                                        type="button"
                                        disabled={isSaving}
                                        onClick={() => handleSaveRemarks(ship)}
                                        className="px-2 py-1 rounded-md text-[10px] font-bold bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/30 cursor-pointer"
                                      >
                                        Save
                                      </button>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap text-[11px] text-slate-400">
                                  {collected ? (
                                    <div>
                                      <div className="text-emerald-300 font-medium">
                                        {ship.podCollectedAt ? formatDateTime(ship.podCollectedAt) : 'Marked Yes'}
                                      </div>
                                      {ship.podCollectedBy && (
                                        <div className="text-slate-500">{ship.podCollectedBy}</div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-600 italic">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default PodTracker;
