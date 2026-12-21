# Learning Studio — Specification

## 1. Memory Training (`/api/studios/learning/memory-palace`)
- **Memory Palace Builder**: Maps target recall items onto structured spatial loci (`Entrance Gate`, `Atrium Pillar`, `Marble Staircase`, `Observatory Dome`, etc.) with vivid sensory associations.
- **Recall Assessment**: `evaluateMemoryPalaceRecall` grades user recall submissions against the stored palace sequence, returning accuracy percentage, item-by-item comparisons, and targeted coaching feedback.

## 2. Spaced Repetition Learning System (`/api/studios/learning/flashcards`)
- Implements the deterministic **SuperMemo-2 (SM-2)** scheduling algorithm (`reviewSpacedRepetitionCard`):
  - Quality ratings `0`–`5`.
  - Ratings `< 3` reset `repetitions = 0` and `intervalDays = 1`.
  - Ratings $\ge 3$ advance `repetitions`, compute `intervalDays` (`1`, `6`, or `round(prevInterval * easinessFactor)`), and update `easinessFactor` with a floor of `1.3`.
  - Computes exact ISO `nextDueAt` timestamps.

## 3. Skill Learning Challenge Generator (`/api/studios/learning/skill-challenge`)
- Generates structured skill roadmaps with learning objectives, required sub-skills, ordered practice milestones, and self-assessment rubrics.
- Includes explicit `honestTimeDisclaimer` reminding learners that practice hours are approximate guidelines and not a guarantee of instant mastery.

## 4. Personal Development Utilities (`/api/studios/learning/habits` & Box Breathing)
- **Box Breathing Protocol**: Interactive `4s Inhale` $\rightarrow$ `4s Hold` $\rightarrow$ `4s Exhale` $\rightarrow$ `4s Hold` cadence accompanied by an explicit non-medical wellness disclaimer.
- **Habit & Daily Practice Tracker**: Tracks caller-isolated daily check-ins, streak counters, and completion logs.
