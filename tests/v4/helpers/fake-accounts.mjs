/** 单元测试用最小账号表（只实现 v4 用到的查询方法）。 */

export function createFakeAccounts({ files = {} } = {}) {
    const users = new Map([
        ['U-admin', { id: 'U-admin', username: 'admin', displayName: '管理员', role: 'admin', status: 'active' }],
        ['U-t1', { id: 'U-t1', username: 't1', displayName: '张老师', role: 'teacher', status: 'active', studentAnswerAccess: false }],
        ['U-t2', { id: 'U-t2', username: 't2', displayName: '李老师', role: 'teacher', status: 'active', studentAnswerAccess: true }],
        ['U-s1', { id: 'U-s1', username: 's1', displayName: '学生甲', role: 'student', status: 'active', teacherId: 'U-t1' }],
        ['U-s2', { id: 'U-s2', username: 's2', displayName: '学生乙', role: 'student', status: 'active', teacherId: 'U-t1' }],
        ['U-s3', { id: 'U-s3', username: 's3', displayName: '学生丙', role: 'student', status: 'active', teacherId: 'U-t2' }],
        ['U-s4', { id: 'U-s4', username: 's4', displayName: '学生丁', role: 'student', status: 'disabled', teacherId: 'U-t1' }]
    ]);
    for (const [id, patch] of Object.entries(files)) {
        if (users.has(id)) users.set(id, { ...users.get(id), ...patch });
        else users.set(id, { id, ...patch });
    }
    const getById = (id) => users.get(String(id)) ?? null;
    return {
        users,
        getById,
        list: () => [...users.values()],
        studentsOf: (teacherId) => [...users.values()].filter((user) => user.role === 'student' && user.teacherId === teacherId),
        teacherOf: (student) => (student && student.teacherId ? users.get(student.teacherId) ?? null : null),
        setStudentAnswerAccess: (teacherId, value) => {
            const teacher = users.get(teacherId);
            if (!teacher) return null;
            teacher.studentAnswerAccess = Boolean(value);
            return teacher;
        }
    };
}
