import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import axios from 'axios';
import LorryReceiptModal from '../../components/LorryReceiptModal';

const PAGE_SIZE = 10;

const STATUS_STYLES = {
  PENDING: {
    pill: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
    dot: 'bg-amber-400',
    label: 'Pending'
  },
  READY_FOR_DISPATCH: {
    pill: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
    dot: 'bg-sky-400',
    label: 'Ready'
  },
  DISPATCHED: {
    pill: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
    dot: 'bg-blue-400',
    label: 'Dispatched'
  },
  IN_TRANSIT: {
    pill: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30',
    dot: 'bg-cyan-400 animate-pulse',
    label: 'In Transit'
  },
  ARRIVED: {
    pill: 'bg-purple-500/10 text-purple-300 border-purple-500/30',
    dot: 'bg-purple-400',
    label: 'Arrived'
  },
  DELIVERED: {
    pill: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
    dot: 'bg-emerald-400',
    label: 'Delivered'
  }
};

const ActiveManifests = ({ workspaces = [] }) => {
  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [error, setError] = useState('');
  const [manifestFilter, setManifestFilter] = useState('day');
  const [receiverFilter, setReceiverFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [viewingLrShipment, setViewingLrShipment] = useState(null);
  const refreshTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const fetchManifests = useCallback(async (isManual = false) => {
    const startTime = Date.now();
    if (isManual) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError('');
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get(`/api/shipments?timeRange=${manifestFilter}`, {
        params: { _t: Date.now() },
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      setShipments(res.data.shipments || []);
      setCurrentPage(1);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error fetching active manifests:', err);
      setError(err.response?.data?.message || 'Failed to load active manifests.');
    } finally {
      if (isManual) {
        const elapsed = Date.now() - startTime;
        const remaining = Math.max(0, 400 - elapsed);
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = setTimeout(() => setRefreshing(false), remaining);
      } else {
        setLoading(false);
      }
    }
  }, [manifestFilter]);

  useEffect(() => {
    fetchManifests(false);
  }, [fetchManifests]);

  const consigneeOptions = useMemo(() => {
    const names = new Set();
    shipments.forEach((ship) => {
      const name = ship.logistics?.receiver?.name?.trim();
      if (name) names.add(name);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [shipments]);

  useEffect(() => {
    if (receiverFilter !== 'ALL' && !consigneeOptions.includes(receiverFilter)) {
      setReceiverFilter('ALL');
    }
  }, [consigneeOptions, receiverFilter]);

  const filteredShipments = useMemo(() => {
    if (receiverFilter === 'ALL') return shipments;
    const target = receiverFilter.toLowerCase();
    return shipments.filter(
      (ship) => (ship.logistics?.receiver?.name?.trim().toLowerCase() || '') === target
    );
  }, [shipments, receiverFilter]);

  const summary = useMemo(() => {
    let totalFreight = 0;
    let activeCount = 0;
    let podYesCount = 0;
    let openExceptionsCount = 0;

    filteredShipments.forEach((ship) => {
      totalFreight += Number(ship.accounting?.baseRateApplied || 0);
      if (ship.status !== 'DELIVERED') activeCount += 1;
      if (ship.podStatus === 'COLLECTED' || ship.podStatus === 'VERIFIED') podYesCount += 1;
      const openExp = ship.exceptions?.filter((e) => e.status === 'OPEN').length || 0;
      openExceptionsCount += openExp;
    });

    return {
      totalCount: filteredShipments.length,
      totalFreight,
      activeCount,
      podYesCount,
      openExceptionsCount
    };
  }, [filteredShipments]);

  const formatTime = (value) => {
    if (!value) return '';
    return new Date(value).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).toUpperCase();
  };

  const handleExportExcel = async () => {
    if (filteredShipments.length === 0) return;
    setExporting(true);
    setError('');
    try {
      const token = localStorage.getItem('token');
      let exportUrl = `/api/shipments/export?timeRange=${manifestFilter}`;
      if (receiverFilter !== 'ALL') {
        exportUrl += `&receiverName=${encodeURIComponent(receiverFilter)}`;
      }
      const res = await axios.get(exportUrl, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        responseType: 'blob'
      });
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `mis_report_${manifestFilter}_${new Date().toISOString().split('T')[0]}.xlsx`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Error exporting Excel:', err);
      setError('Failed to export Excel report.');
    } finally {
      setExporting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(filteredShipments.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const paginatedShipments = filteredShipments.slice(startIndex, startIndex + PAGE_SIZE);
  const endIndex = Math.min(startIndex + PAGE_SIZE, filteredShipments.length);

  const apiBase = process.env.REACT_APP_API_URL || 'http://localhost:3000';
  const periodLabels = {
    day: 'Today',
    yesterday: 'Yesterday',
    '10days': 'Last 10 Days',
    '15days': 'Last 15 Days',
    month: 'Last 30 Days',
    year: 'Last 12 Months'
  };
  const periodLabel = periodLabels[manifestFilter] || 'Today';

  return (
    <div className="bg-[#0d1321]/95 border border-slate-700/70 rounded-2xl shadow-2xl overflow-hidden">
      {/* Top Accent Bar */}
      <div className="h-1 w-full bg-gradient-to-r from-cyan-500 via-emerald-400 to-blue-500" />

      <div className="p-4 sm:p-6">
        {/* Header & Filter Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-800/90">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/15 border border-emerald-500/30 text-emerald-300 shrink-0">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-xl font-bold text-white tracking-tight">MIS Report</h2>
                <span className="bg-cyan-500/10 border border-cyan-500/30 text-[11px] font-bold text-cyan-300 px-2.5 py-0.5 rounded-full">
                  {filteredShipments.length} {filteredShipments.length === 1 ? 'record' : 'records'}
                </span>
                <span className="bg-slate-800/90 border border-slate-700 text-[11px] font-medium text-slate-300 px-2.5 py-0.5 rounded-full">
                  {periodLabel}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Dispatch manifest overview with consignee filtering and formatted Excel export.
                {lastUpdated && (
                  <span className="text-slate-500 ml-2">
                    · Updated {lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).toUpperCase()}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Consignee Filter */}
            <div className="relative">
              <svg className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
              </svg>
              <select
                value={receiverFilter}
                onChange={(e) => {
                  setReceiverFilter(e.target.value);
                  setCurrentPage(1);
                }}
                aria-label="Filter manifests by Consignee (Receiver)"
                className="appearance-none bg-[#090d16] border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-100 rounded-xl pl-8 pr-8 py-2.5 focus:outline-none focus:border-cyan-400 cursor-pointer transition max-w-[230px]"
              >
                <option value="ALL">All Consignees (Receiver)</option>
                {consigneeOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <svg className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </div>

            {/* Day / Month / Year Filter */}
            <div className="relative">
              <svg className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <select
                value={manifestFilter}
                onChange={(e) => setManifestFilter(e.target.value)}
                aria-label="Filter manifests by time range"
                className="appearance-none bg-[#090d16] border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-100 rounded-xl pl-8 pr-8 py-2.5 focus:outline-none focus:border-cyan-400 cursor-pointer transition"
              >
                <option value="day">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="10days">Last 10 Days</option>
                <option value="15days">Last 15 Days</option>
                <option value="month">Month</option>
                <option value="year">Year</option>
              </select>
              <svg className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </div>

            {/* Refresh */}
            <button
              type="button"
              onClick={() => fetchManifests(true)}
              disabled={loading || refreshing}
              className="bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border border-slate-700 text-xs font-semibold px-3.5 py-2.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <svg className={`w-3.5 h-3.5 ${loading || refreshing ? 'animate-spin text-cyan-400' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>

            {/* Export Excel */}
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filteredShipments.length === 0 || loading || exporting}
              className="bg-gradient-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-lg shadow-emerald-900/25 transition flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {exporting ? 'Exporting...' : 'Export Excel'}
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 my-5">
          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">Total Manifests</p>
              <p className="text-xl font-bold text-white mt-0.5">{summary.totalCount}</p>
            </div>
            <div className="w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2" />
              </svg>
            </div>
          </div>

          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">Base Freight</p>
              <p className="text-xl font-bold text-emerald-300 mt-0.5">
                ₹{summary.totalFreight.toLocaleString('en-IN')}
              </p>
            </div>
            <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 font-bold text-sm">
              ₹
            </div>
          </div>

          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">Active Trips</p>
              <div className="flex items-baseline gap-2 mt-0.5">
                <p className="text-xl font-bold text-amber-300">{summary.activeCount}</p>
                {summary.openExceptionsCount > 0 && (
                  <span className="text-[10px] font-bold text-rose-400">
                    {summary.openExceptionsCount} alert{summary.openExceptionsCount > 1 ? 's' : ''}
                  </span>
                )}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1" />
              </svg>
            </div>
          </div>

          <div className="rounded-xl bg-[#090d16]/80 border border-slate-800 px-4 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">POD Yes</p>
              <p className="text-xl font-bold text-emerald-300 mt-0.5">{summary.podYesCount}</p>
            </div>
            <div className="w-9 h-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            {error}
          </div>
        )}

        {/* Table Container */}
        {loading && shipments.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-[#090d16]/60 py-16 text-center text-slate-400 text-sm">
            <div className="inline-block w-6 h-6 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin mb-3" />
            <p>Loading MIS report records…</p>
          </div>
        ) : filteredShipments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 bg-[#090d16]/50 flex flex-col items-center justify-center py-16 text-slate-400">
            <div className="w-12 h-12 rounded-2xl bg-slate-800/80 border border-slate-700 flex items-center justify-center mb-3 text-slate-500">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
              </svg>
            </div>
            <p className="text-sm font-medium text-slate-300">No records found</p>
            <p className="text-xs text-slate-500 mt-1">
              No manifests match {periodLabel.toLowerCase()}
              {receiverFilter !== 'ALL' ? ` for "${receiverFilter}"` : ''}.
            </p>
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-slate-800 overflow-hidden bg-[#090d16]/60">
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse min-w-[1360px]">
                  <thead>
                    <tr className="bg-slate-900/90 border-b border-slate-800 text-[10px] font-bold uppercase tracking-widest text-slate-400">
                      <th className="py-3.5 px-4 whitespace-nowrap">Date & Time</th>
                      <th className="py-3.5 px-4 whitespace-nowrap">LR Number</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Status</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Consignor (Sender)</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Consignee (Receiver)</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Route</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Vehicle / Driver</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Vendor Details</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">Commodity</th>
                      <th className="py-3.5 px-3 text-right whitespace-nowrap">Base Rate</th>
                      <th className="py-3.5 px-3 whitespace-nowrap">POD</th>
                      <th className="py-3.5 px-4 text-center whitespace-nowrap">LR Copy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {paginatedShipments.map((ship) => {
                      const openExceptions = ship.exceptions?.filter((e) => e.status === 'OPEN') || [];
                      const createdDate = ship.metadata?.createdAt
                        ? new Date(ship.metadata.createdAt).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric'
                          })
                        : '—';
                      const createdTime = formatTime(ship.metadata?.createdAt);
                      const statusMeta = STATUS_STYLES[ship.status] || {
                        pill: 'bg-slate-700/30 text-slate-300 border-slate-600/40',
                        dot: 'bg-slate-400',
                        label: ship.status || 'Unknown'
                      };
                      const podKey = ship.podStatus || 'PENDING';

                      return (
                        <tr
                          key={ship._id}
                          className="hover:bg-cyan-500/[0.04] transition-colors group"
                        >
                          {/* Date & Time */}
                          <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                            <div className="text-slate-100 font-medium">{createdDate}</div>
                            {createdTime && (
                              <div className="text-slate-500 text-[11px] mt-0.5 tabular-nums">{createdTime}</div>
                            )}
                          </td>

                          {/* Tracking # */}
                          <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-cyan-300 font-bold tracking-wide group-hover:text-cyan-200 transition-colors">
                                {ship.trackingNumber}
                              </span>
                            </div>
                            {openExceptions.length > 0 && (
                              <span className="inline-flex items-center gap-1 mt-1 text-[9px] font-bold uppercase tracking-wider bg-rose-500/15 text-rose-300 px-1.5 py-0.5 rounded-full border border-rose-500/30">
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
                                {openExceptions.length} exception{openExceptions.length > 1 ? 's' : ''}
                              </span>
                            )}
                          </td>

                          {/* Status */}
                          <td className="py-3.5 px-3 whitespace-nowrap align-middle">
                            <span className={`inline-flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase px-2.5 py-1 rounded-full border ${statusMeta.pill}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} />
                              {statusMeta.label}
                            </span>
                          </td>

                          {/* Sender */}
                          <td className="py-3.5 px-3 align-middle min-w-[140px]">
                            <div className="text-slate-100 font-medium whitespace-nowrap">
                              {ship.logistics?.sender?.name || '—'}
                            </div>
                            {ship.logistics?.sender?.phone && (
                              <div className="text-slate-500 text-[11px] mt-0.5 whitespace-nowrap tabular-nums">
                                {ship.logistics.sender.phone}
                              </div>
                            )}
                          </td>

                          {/* Receiver */}
                          <td className="py-3.5 px-3 align-middle min-w-[165px]">
                            <div className="text-white font-semibold whitespace-nowrap">
                              {ship.logistics?.receiver?.name || '—'}
                            </div>
                            {ship.logistics?.receiver?.phone && (
                              <div className="text-slate-500 text-[11px] mt-0.5 whitespace-nowrap tabular-nums">
                                {ship.logistics.receiver.phone}
                              </div>
                            )}
                          </td>

                          {/* Route */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5 text-slate-200 font-medium">
                              <span>{ship.logistics?.transport?.origin || '—'}</span>
                              <span className="text-cyan-400 text-[11px]">→</span>
                              <span>{ship.logistics?.transport?.destination || '—'}</span>
                            </div>
                          </td>

                          {/* Vehicle / Driver */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold text-slate-100 bg-slate-800/90 border border-slate-700 px-2 py-0.5 rounded-md whitespace-nowrap">
                                {ship.logistics?.transport?.vehicleNumber || '—'}
                              </span>
                              {ship.logistics?.transport?.vehicleType && (
                                <span className="text-[10px] text-slate-400 whitespace-nowrap">
                                  {ship.logistics.transport.vehicleType}
                                </span>
                              )}
                            </div>
                            {(ship.logistics?.transport?.driverName || ship.logistics?.transport?.driverPhone) && (
                              <div className="text-slate-400 text-[11px] mt-1 whitespace-nowrap">
                                {ship.logistics?.transport?.driverName || ''}
                                {ship.logistics?.transport?.driverPhone && (
                                  <span className="text-slate-500 tabular-nums"> · {ship.logistics.transport.driverPhone}</span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Vendor Details */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            {ship.vendorDetails ? (
                              <div
                                title={`Freight: ₹${ship.vendorDetails.freight.toLocaleString('en-IN')} | DCM: ₹${ship.vendorDetails.dcmCharges.toLocaleString('en-IN')} | Toll: ₹${ship.vendorDetails.tollAmt.toLocaleString('en-IN')}`}
                              >
                                <div className="text-slate-100 font-semibold">
                                  {ship.vendorDetails.vendorName || 'N/A'}
                                </div>
                                <div className="flex items-center gap-1.5 mt-1">
                                  {ship.vendorDetails.vehicleOwnership ? (
                                    <span
                                      className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${
                                        ship.vendorDetails.vehicleOwnership === 'Replacement'
                                          ? 'bg-orange-500/15 text-orange-300 border-orange-500/30'
                                          : ship.vendorDetails.vehicleOwnership === 'Regular'
                                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                          : 'bg-slate-700/40 text-slate-300 border-slate-600/40'
                                      }`}
                                    >
                                      {ship.vendorDetails.vehicleOwnership}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-medium text-slate-500">N/A</span>
                                  )}
                                  {ship.vendorDetails.totalAmt > 0 && (
                                    <span className="text-[11px] font-semibold text-amber-300 tabular-nums">
                                      ₹{ship.vendorDetails.totalAmt.toLocaleString('en-IN')}
                                    </span>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <span className="inline-block text-[10px] font-semibold uppercase tracking-wider text-slate-400 bg-slate-800/70 border border-slate-700/70 px-2 py-0.5 rounded">
                                N/A
                              </span>
                            )}
                          </td>

                          {/* Commodity */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            <span className="text-slate-300 bg-slate-800/50 border border-slate-700/60 px-2 py-0.5 rounded-md text-[11px]">
                              {ship.logistics?.transport?.commodityType || '—'}
                            </span>
                          </td>

                          {/* Base Rate */}
                          <td className="py-3.5 px-3 text-right align-middle whitespace-nowrap">
                            <span className="text-emerald-300 font-bold text-[13px] tabular-nums">
                              ₹{Number(ship.accounting?.baseRateApplied || 0).toLocaleString('en-IN')}
                            </span>
                          </td>

                          {/* POD */}
                          <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                            {(() => {
                              const isYes = podKey === 'COLLECTED' || podKey === 'VERIFIED';
                              const tooltip = [
                                ship.podCollectedBy ? `By: ${ship.podCollectedBy}` : '',
                                ship.podRemarks ? `Remarks: ${ship.podRemarks}` : ''
                              ].filter(Boolean).join(' | ');
                              return (
                                <span
                                  title={tooltip || undefined}
                                  className={`inline-block px-3 py-0.5 rounded-full font-bold text-[10px] tracking-wider border ${
                                    isYes
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  }`}
                                >
                                  {isYes ? 'Yes' : 'No'}
                                </span>
                              );
                            })()}
                          </td>

                          {/* LR Copy */}
                          <td className="py-3.5 px-4 text-center align-middle whitespace-nowrap">
                            {ship.lrCopyUrl === 'MONTHLY_INVOICE' ? (
                              <span className="inline-block text-[10px] text-sky-300 font-bold bg-sky-500/10 border border-sky-500/30 px-2.5 py-1 rounded-lg">
                                Monthly Inv.
                              </span>
                            ) : ship.lrCopyUrl === 'ONLINE' ? (
                              <button
                                type="button"
                                onClick={() => setViewingLrShipment(ship)}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 px-2.5 py-1 rounded-lg cursor-pointer transition"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                </svg>
                                View LR
                              </button>
                            ) : ship.lrCopyUrl ? (
                              <a
                                href={`${apiBase}${ship.lrCopyUrl}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 px-2.5 py-1 rounded-lg transition"
                              >
                                Open LR
                              </a>
                            ) : (
                              <span className="text-slate-500 text-[11px] italic">Pending</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pagination Bar */}
            <div className="mt-4 px-4 py-3 rounded-xl bg-[#090d16]/80 border border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-400">
              <div>
                Showing <span className="text-white font-semibold tabular-nums">{startIndex + 1}</span>–
                <span className="text-white font-semibold tabular-nums">{endIndex}</span> of{' '}
                <span className="text-white font-semibold tabular-nums">{filteredShipments.length}</span> records
                <span className="text-slate-500 ml-2">· Page {safePage} of {totalPages}</span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safePage === 1}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:border-cyan-400 hover:text-cyan-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition font-medium"
                >
                  ← Prev
                </button>

                {Array.from({ length: totalPages }, (_, idx) => idx + 1)
                  .filter((page) => page === 1 || page === totalPages || Math.abs(page - safePage) <= 1)
                  .reduce((acc, page, idx, arr) => {
                    if (idx > 0 && page - arr[idx - 1] > 1) {
                      acc.push(`ellipsis-${page}`);
                    }
                    acc.push(page);
                    return acc;
                  }, [])
                  .map((item) =>
                    typeof item === 'string' ? (
                      <span key={item} className="px-2 text-slate-600">
                        …
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setCurrentPage(item)}
                        className={`min-w-[34px] px-2.5 py-1.5 rounded-lg border text-xs font-bold cursor-pointer transition tabular-nums ${
                          item === safePage
                            ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.2)]'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-cyan-400/60'
                        }`}
                      >
                        {item}
                      </button>
                    )
                  )}

                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage === totalPages}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:border-cyan-400 hover:text-cyan-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition font-medium"
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {viewingLrShipment && (
        <LorryReceiptModal
          shipment={viewingLrShipment}
          onClose={() => setViewingLrShipment(null)}
          workspaces={workspaces}
        />
      )}
    </div>
  );
};

export default ActiveManifests;
