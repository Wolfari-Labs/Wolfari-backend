# Task template — sao chép thành task record khi giao việc

## Identity và ownership

- task_id / parent_task / phase:
- owner / integrator / reviewer:
- base_sha / branch / worktree:
- owned_paths / shared_files cần integrator xử lý:
- depends_on / upstream contract-policy revision:

## Mục tiêu và phạm vi

- Vấn đề cụ thể cần giải quyết:
- Output phải có và behavior quan sát được:
- Non-goals / files không sở hữu:
- Master sections / requirement IDs / gate liên quan:

## Contract và invariants

- Inputs/outputs/errors/missing-data semantics:
- Compatibility và constraints không được đổi:
- Data/config/schema/profile dependencies:
- Counterexample/acceptance cases:

## Thực hiện và kiểm chứng

- Steps có dependency, checkpoint trước mutation/long job:
- Commands có thật hoặc phải tạo:
- Test environment/target isolation:
- Expected artifacts + locators:
- Independent verification cần thiết:
- Rollback/reversal và giới hạn quyền:

## Result do worker điền

- status TODO / IN_PROGRESS / BLOCKED / DONE:
- actual HEAD/diff/input hashes:
- changes + output paths:
- actual commands/results/evidence:
- known limitations / blocker / unknown outcomes:
- invalidated/reused evidence và lý do:
- next safe action / worker process identity:

Không điền DONE trước khi output và assertions cần thiết có thật. Worker gửi result cho integrator; không ghi shared STATUS thay integrator.
