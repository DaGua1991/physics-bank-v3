/**
 * 能力码（M2 · 唯一来源，技术文档 §5.4）。
 * 角色 → 能力集合；判定只走 hasCapability，不在业务层散写 if role === 'student'。
 */
export const CAPABILITIES = [
    'question.read',
    'question.answer',
    'question.write',
    'question.delete',
    'import.use',
    'import.commit',
    'taxonomy.manage',
    'favorite.manage',
    'cart.use',
    'submission.create',
    'submission.review',
    'correction.create',
    'correction.read',
    'correction.handle',
    'paper.write',
    'paper.publish',
    'paper.my',
    'export.create',
    'user.manage',
    'teacher.settings',
    'audit.read'
];

export const ROLE_CAPABILITIES = Object.freeze({
    admin: Object.freeze([
        'question.read', 'question.answer', 'question.write', 'question.delete', 'import.use', 'import.commit',
        'taxonomy.manage', 'favorite.manage', 'cart.use', 'submission.review', 'correction.create', 'correction.read',
        'correction.handle', 'paper.write', 'paper.publish', 'export.create', 'user.manage', 'teacher.settings', 'audit.read'
    ]),
    teacher: Object.freeze([
        'question.read', 'question.answer', 'import.use', 'favorite.manage', 'cart.use', 'submission.create',
        'correction.create', 'correction.read', 'paper.write', 'paper.publish', 'export.create', 'teacher.settings'
    ]),
    student: Object.freeze([
        'question.read', 'favorite.manage', 'correction.create', 'correction.read', 'paper.my', 'export.create'
    ])
});

export function capabilitiesOf(role) {
    return [...(ROLE_CAPABILITIES[role] ?? [])];
}

export function hasCapability(role, capability) {
    return (ROLE_CAPABILITIES[role] ?? []).includes(capability);
}
