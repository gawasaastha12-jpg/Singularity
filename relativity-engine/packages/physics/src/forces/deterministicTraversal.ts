import { Octree } from './octree';
import { G } from '../constants/physicalConstants';

export let audit_totalNodesVisited = 0;
export let audit_approximationsPerformed = 0;
export let audit_exactInteractions = 0;

export function resetAuditCounters() {
    audit_totalNodesVisited = 0;
    audit_approximationsPerformed = 0;
    audit_exactInteractions = 0;
}

export function traverseForBody(
    i: number,
    bx: number,
    by: number,
    bz: number,
    tree: Octree,
    eps2: number,
    theta: number,
    stack: Int32Array
): { ax: number, ay: number } {
    let ax = 0;
    let ay = 0;

    let top = 0;
    stack[top++] = 0; // push root node (index 0)

    while (top > 0) {
        const nodeIdx = stack[--top];
        audit_totalNodesVisited++;

        const isLeaf = tree.bodyIndex[nodeIdx] !== -1;

        if (isLeaf) {
            const states = tree.bodiesState;
            const masses = tree.bodiesMasses;
            let b = tree.bodyIndex[nodeIdx];

            while (b !== -1) {
                if (b !== i && states !== null && masses !== null) {
                    audit_exactInteractions++;
                    const bix = b * 4;
                    const bdx = states[bix] - bx;
                    const bdy = states[bix + 1] - by;
                    const bdz = 0 - bz;
                    const bDistSq = bdx * bdx + bdy * bdy + bdz * bdz + eps2;
                    if (bDistSq > 0) {
                        const bInvDist = 1 / Math.sqrt(bDistSq);
                        const bInvDist3 = bInvDist * bInvDist * bInvDist;
                        const forceStr = G * masses[b] * bInvDist3;
                        ax += forceStr * bdx;
                        ay += forceStr * bdy;
                    }
                }
                b = tree.bodyNext[b];
            }
            continue;
        }

        const dx = tree.comX[nodeIdx] - bx;
        const dy = tree.comY[nodeIdx] - by;
        const dz = tree.comZ[nodeIdx] - bz;

        const distSq = dx * dx + dy * dy + dz * dz + eps2;
        const distance = Math.sqrt(distSq);
        const nodeHalfSize = tree.halfSize[nodeIdx];
        const boundHalfSize = nodeHalfSize * (1 + 1e-12);
        const containsTarget =
            Math.abs(bx - tree.centerX[nodeIdx]) <= boundHalfSize &&
            Math.abs(by - tree.centerY[nodeIdx]) <= boundHalfSize &&
            Math.abs(bz - tree.centerZ[nodeIdx]) <= boundHalfSize;

        if (!containsTarget && ((2 * nodeHalfSize) / distance) < theta) {
            audit_approximationsPerformed++;

            const m = tree.mass[nodeIdx];
            const invDist = 1 / distance;
            const invDist3 = invDist * invDist * invDist;
            const forceStr = G * m * invDist3;

            ax += forceStr * dx;
            ay += forceStr * dy;
        } else {
            const cBase = nodeIdx * 8;
            for (let c = 7; c >= 0; c--) {
                const childIdx = tree.child[cBase + c];
                if (childIdx !== -1) {
                    stack[top++] = childIdx;
                }
            }
        }
    }

    return { ax, ay };
}
