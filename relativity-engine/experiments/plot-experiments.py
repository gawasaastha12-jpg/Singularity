import csv
import os
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np

OUT_DIR = os.path.join(os.path.dirname(__file__), 'output')


def plot_kepler():
    summary_path = os.path.join(OUT_DIR, 'kepler-summary.csv')
    with open(summary_path, newline='') as f:
        rows = list(csv.DictReader(f))

    dts = [float(r['dt']) for r in rows]
    max_e = [float(r['maxRelEnergyError']) for r in rows]
    final_e = [float(r['finalRelEnergyError']) for r in rows]
    period_err = [float(r['relPeriodError']) for r in rows]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11, 4.5))

    ax1.loglog(dts, max_e, 'o-', label='Max |dE / E0|', linewidth=2, markersize=7)
    ax1.loglog(dts, final_e, 's--', label='Final |dE / E0|', linewidth=1.5, markersize=6)
    ref_x = np.array(dts)
    ref_y = max_e[1] * (ref_x / dts[1]) ** 2
    ax1.loglog(ref_x, ref_y, ':', color='gray', label='O(dt^2) slope')
    ax1.set_xlabel('Time step dt')
    ax1.set_ylabel('Relative Energy Error |dE / E0|')
    ax1.set_title('2D Two-Body Inverse-Square Kepler (100 Orbits, e=0.5): Energy Error')
    ax1.grid(True, which='both', alpha=0.3)
    ax1.legend()

    ax2.loglog(dts, period_err, 'D-', color='tab:orange', label='|T_meas - T_theory| / T_theory', linewidth=2, markersize=7)
    ref_p = period_err[1] * (ref_x / dts[1]) ** 2
    ax2.loglog(ref_x, ref_p, ':', color='gray', label='O(dt^2) slope')
    ax2.set_xlabel('Time step dt')
    ax2.set_ylabel('Relative Period Error')
    ax2.set_title('2D Two-Body Kepler (100 Orbits): Period Error vs dt')
    ax2.grid(True, which='both', alpha=0.3)
    ax2.legend()

    fig.tight_layout()
    fig.savefig(os.path.join(OUT_DIR, 'kepler-energy-vs-dt.png'), dpi=150)
    plt.close(fig)


def plot_cold_collapse():
    ts_path = os.path.join(OUT_DIR, 'cold-collapse-timeseries.csv')
    with open(ts_path, newline='') as f:
        rows = list(csv.DictReader(f))

    series = {}
    for r in rows:
        key = (int(r['seed']), float(r['epsilon']), float(r['dt']))
        series.setdefault(key, {'t_dyn': [], 'vU': [], 'vW': [], 'err': [], 'r50': [], 'bound': []})
        series[key]['t_dyn'].append(float(r['tOverTDyn']))
        series[key]['vU'].append(float(r['virialRatioU']))
        series[key]['vW'].append(float(r['virialRatioW']))
        series[key]['err'].append(float(r['relEnergyError']))
        series[key]['r50'].append(float(r['rHalfMass']))
        series[key]['bound'].append(float(r['boundFraction']))

    # Figure 1: Virial ratios (2K/|W| vs 2K/|U|) and energy error
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 9), sharex=True)
    for col, eps in enumerate([5.0, 40.0]):
        ax_v = axes[0, col]
        ax_e = axes[1, col]
        for seed, color in [(42, 'tab:blue'), (123, 'tab:green'), (999, 'tab:purple')]:
            s = series[(seed, eps, 0.025)]
            ax_v.plot(s['t_dyn'], s['vW'], color=color, linewidth=1.6, label=f'2K/|W| seed={seed}')
            ax_v.plot(s['t_dyn'], s['vU'], '--', color=color, alpha=0.55, linewidth=1.2, label=f'2K/|U| seed={seed}')
            ax_e.semilogy(s['t_dyn'][1:], np.maximum(s['err'][1:], 1e-16), color=color, linewidth=1.5, label=f'seed={seed}, dt=0.025')

        s_dt = series[(42, eps, 0.05)]
        ax_e.semilogy(s_dt['t_dyn'][1:], np.maximum(s_dt['err'][1:], 1e-16), '--', color='tab:orange', linewidth=1.4, label='seed=42, dt=0.05')

        ax_v.axhline(1.0, color='black', linestyle=':', linewidth=1.2, label='Virial eq. (=1)')
        ax_v.set_title(f'2D Inverse-Square Cold Collapse (N=1000): 2K/|W| vs 2K/|U|, eps={int(eps)}')
        ax_v.set_ylabel('Virial Ratio')
        ax_v.grid(True, alpha=0.3)
        ax_v.legend(ncol=2, fontsize=7.5)

        ax_e.axhline(0.01, color='red', linestyle=':', linewidth=1.2, label='1% error threshold')
        ax_e.set_title(f'Relative Energy Error |dE / E0|, eps={int(eps)}')
        ax_e.set_xlabel('Dynamical Time t / t_dyn  [t_dyn = sqrt(R^3 / (G M))]')
        ax_e.set_ylabel('Relative Energy Error')
        ax_e.grid(True, which='both', alpha=0.3)
        ax_e.legend(fontsize=8)

    fig.tight_layout()
    fig.savefig(os.path.join(OUT_DIR, 'cold-collapse-virial-energy.png'), dpi=150)
    plt.close(fig)

    # Figure 2: R50 and bound particle fraction over time for every seed
    fig2, (ax_r, ax_b) = plt.subplots(2, 1, figsize=(10.5, 8), sharex=True)
    for eps, color in [(5.0, 'tab:red'), (40.0, 'tab:blue')]:
        for seed, ls in [(42, '-'), (123, '--'), (999, ':')]:
            s = series[(seed, eps, 0.025)]
            lbl = f'eps={int(eps)}, seed={seed}'
            ax_r.plot(s['t_dyn'], s['r50'], color=color, linestyle=ls, linewidth=1.6, label=lbl)
            ax_b.plot(s['t_dyn'], s['bound'], color=color, linestyle=ls, linewidth=1.6, label=lbl)

    ax_r.set_title('2D Inverse-Square Cold Collapse (N=1000, dt=0.025): Half-Mass Radius & Bound Fraction')
    ax_r.set_ylabel('Half-Mass Radius R_50 (all particles)')
    ax_r.grid(True, alpha=0.3)
    ax_r.legend(ncol=2, fontsize=8.5)

    ax_b.set_xlabel('Dynamical Time t / t_dyn  [t_dyn = sqrt(R^3 / (G M))]')
    ax_b.set_ylabel('Bound Particle Fraction (E_i < 0)')
    ax_b.set_ylim(0, 1.05)
    ax_b.grid(True, alpha=0.3)
    ax_b.legend(ncol=2, fontsize=8.5)

    fig2.tight_layout()
    fig2.savefig(os.path.join(OUT_DIR, 'cold-collapse-radius.png'), dpi=150)
    plt.close(fig2)


if __name__ == '__main__':
    plot_kepler()
    plot_cold_collapse()
    print('Plots saved to', OUT_DIR)
