"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowsOutSimple,
  Buildings,
  CaretRight,
  ClipboardText,
  Database,
  Envelope,
  FileText,
  FlowArrow,
  GearSix,
  GitBranch,
  GlobeHemisphereWest,
  LockKey,
  Pause,
  Play,
  Scales,
  SealCheck,
  Shield,
  SignIn,
  Sparkle,
  Stack,
  Translate,
  UsersThree,
} from "@phosphor-icons/react";

const appOrigin = (process.env.NEXT_PUBLIC_FLOWMIND_APP_URL || "https://www.flowmind.love").replace(/\/+$/, "");
const appLoginUrl = `${appOrigin}/login?next=${encodeURIComponent("/workbench")}`;

const navLinks = [
  { href: "#about", label: "理念" },
  { href: "#method", label: "方法" },
  { href: "#demo", label: "案例" },
  { href: "#trust", label: "信任" },
];

const methodSteps = [
  {
    icon: <FileText size={24} weight="duotone" />,
    title: "一次提交",
    label: "把文档、偏好和目标放进同一个任务入口。",
    body: "用户不再反复打开对话框，也不需要在多个模型之间搬运上下文。FlowMind 先把任务边界、交付格式和质量标准收拢清楚。",
  },
  {
    icon: <FlowArrow size={24} weight="duotone" />,
    title: "自动拆解",
    label: "把复杂工作拆成可审查的责任单元。",
    body: "系统把任务拆成起草、翻译、审查、整合等角色节点，每个节点只处理自己最该处理的部分，并保留过程记录。",
  },
  {
    icon: <UsersThree size={24} weight="duotone" />,
    title: "多角色协作",
    label: "不同 AI 角色相互补位，不抢答。",
    body: "模型负责调查、整理和生成，工具负责读取资料、保存结果和留下证据，最终回答前再做统一判断。",
  },
  {
    icon: <SealCheck size={24} weight="duotone" />,
    title: "交付成品",
    label: "输出的是可复用的工作成果，不是聊天片段。",
    body: "最终结果带有审查留痕、术语一致性和可回溯依据，适合进入企业现有审批和归档流程。",
  },
];

const demoScenarios = [
  {
    icon: <Translate size={22} weight="duotone" />,
    title: "超长专利翻译",
    before: "以前要拆文档、分批提问、再人工统一术语。",
    after: "现在一次提交，术语和格式在全流程里保持一致。",
  },
  {
    icon: <ClipboardText size={22} weight="duotone" />,
    title: "OA 答复起草",
    before: "以前逐条复制审查意见，再反复校对答复逻辑。",
    after: "现在由多个角色先起草、再审查，律师确认终稿。",
  },
  {
    icon: <Sparkle size={22} weight="duotone" />,
    title: "偏好全程生效",
    before: "以前每次都要重新交代风格、术语和格式。",
    after: "现在偏好一次设置，后续任务自动沿用。",
  },
];

const trustItems = [
  {
    icon: <Database size={25} weight="duotone" />,
    title: "数据不用于训练",
    body: "业务资料只服务当前任务，不进入模型训练或第三方共享链路。",
  },
  {
    icon: <LockKey size={25} weight="duotone" />,
    title: "支持私有化部署",
    body: "可部署到企业自己的服务器和网络边界内，方便合规审查。",
  },
  {
    icon: <GlobeHemisphereWest size={25} weight="duotone" />,
    title: "地域与合规可控",
    body: "支持按业务要求配置服务区域、日志留存和访问边界。",
  },
  {
    icon: <Shield size={25} weight="duotone" />,
    title: "审查留痕可审计",
    body: "关键节点、工具调用和生成结果都能回溯，方便复核。",
  },
];

function Nav() {
  const [active, setActive] = useState("about");

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActive(entry.target.id);
          }
        }
      },
      { rootMargin: "-38% 0px -54% 0px", threshold: 0.01 }
    );

    navLinks.forEach(({ href }) => {
      const section = document.querySelector(href);
      if (section) observer.observe(section);
    });

    return () => observer.disconnect();
  }, []);

  return (
    <header className="site-nav" aria-label="FlowMind navigation">
      <div className="nav-shell">
        <a href={appLoginUrl} className="brand-link" aria-label="登录 FlowMind">
          <span className="brand-mark">FM</span>
          <span className="brand-copy">
            <span>FlowMind</span>
            <small>登录入口</small>
          </span>
        </a>

        <nav className="nav-links" aria-label="页面导航">
          {navLinks.map(({ href, label }) => (
            <a key={href} href={href} className={active === href.slice(1) ? "is-active" : ""}>
              {label}
            </a>
          ))}
        </nav>

        <a href={appLoginUrl} className="login-pill">
          <span>登录</span>
          <SignIn size={17} weight="bold" />
        </a>
      </div>
    </header>
  );
}

function Reveal({
  children,
  delay = 0,
  className = "",
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.18 }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`reveal ${visible ? "is-visible" : ""} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

function WorkflowPreview() {
  const stages = ["文档进入", "拆解任务", "角色协作", "交叉审查", "成品交付"];

  return (
    <div className="workflow-preview" aria-label="FlowMind 工作流预览">
      <div className="workflow-rail" />
      <div className="moving-docket">
        <FileText size={16} weight="fill" />
      </div>

      {stages.map((stage, index) => (
        <div
          className="workflow-node"
          key={stage}
          style={{ animationDelay: `${180 + index * 120}ms` }}
        >
          <span>{index + 1}</span>
          <strong>{stage}</strong>
        </div>
      ))}
    </div>
  );
}

function Hero() {
  return (
    <section className="hero-section">
      <video className="hero-bg-video" src="/scales.mp4" autoPlay muted loop playsInline preload="metadata" />
      <div className="hero-scrim" />

      <div className="container hero-grid">
        <div className="hero-copy">
          <div className="section-kicker">
            <Scales size={16} weight="duotone" />
            企业 AI 工作流重构
          </div>
          <h1>把复制粘贴 AI 的工作，变成一次提交的完整交付</h1>
          <p>
            FlowMind 用多模型编排和审查留痕，把企业里的文档、偏好、角色和质量标准放进同一条工作流。法律 IP 是第一站，不是终点。
          </p>
          <div className="hero-actions">
            <a href={appLoginUrl} className="button-primary">
              <span>登录 FlowMind</span>
              <span className="button-icon">
                <ArrowRight size={17} weight="bold" />
              </span>
            </a>
            <a href="#demo" className="button-secondary">
              查看操作视频
            </a>
          </div>
        </div>

        <div className="hero-panel">
          <div className="panel-topline">
            <span>FlowMind run</span>
            <strong>交付就绪</strong>
          </div>
          <WorkflowPreview />
          <div className="hero-proof-grid">
            <div>
              <strong>多角色</strong>
              <span>起草、翻译、审查、整合各司其职</span>
            </div>
            <div>
              <strong>可留痕</strong>
              <span>每一步都有上下文和依据</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function About() {
  return (
    <section id="about" className="section about-section">
      <div className="container about-grid">
        <Reveal>
          <div className="section-heading">
            <div className="section-kicker">
              <Stack size={16} weight="duotone" />
              我们是谁
            </div>
            <h2>不是给 AI 多接一个入口，而是重构工作本身。</h2>
          </div>
        </Reveal>

        <div className="about-copy">
          <Reveal delay={80}>
            <p>
              现在很多团队使用 AI 的方式，仍然是打开对话框、粘贴资料、等待回答、复制回来，再靠人工修补。AI 很快，但流程仍然碎。
            </p>
          </Reveal>
          <Reveal delay={160}>
            <p>
              FlowMind 的判断更直接：AI 应该嵌入工作流内部，像一个可以分工、校验、留痕的交付系统，而不是一个需要人持续搬运上下文的聊天框。
            </p>
          </Reveal>
        </div>

        <Reveal delay={200} className="comparison-board">
          <div className="comparison-column muted">
            <span>对话框式用法</span>
            <ul>
              <li>人工复制资料</li>
              <li>多轮重复提示</li>
              <li>结果散落在聊天里</li>
              <li>质量靠人补救</li>
            </ul>
          </div>
          <div className="comparison-column strong">
            <span>工作流式用法</span>
            <ul>
              <li>一次提交任务</li>
              <li>角色自动协作</li>
              <li>过程全程留痕</li>
              <li>输出进入交付</li>
            </ul>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function Method() {
  const [active, setActive] = useState(0);

  return (
    <section id="method" className="section method-section">
      <div className="container">
        <Reveal>
          <div className="section-heading narrow">
            <div className="section-kicker">
              <GearSix size={16} weight="duotone" />
              怎么做
            </div>
            <h2>领域知识可以替换，底层编排保持稳定。</h2>
            <p>
              任务进入后被拆解成可负责、可审查、可追溯的节点。法律是第一个落地领域，同一套底座可以进入财税、合规和更多文档密集型流程。
            </p>
          </div>
        </Reveal>

        <div className="method-board">
          <div className="method-steps" role="tablist" aria-label="FlowMind 方法论">
            {methodSteps.map((step, index) => (
              <button
                key={step.title}
                type="button"
                className={active === index ? "is-active" : ""}
                onClick={() => setActive(index)}
                onMouseEnter={() => setActive(index)}
                role="tab"
                aria-selected={active === index}
              >
                <span className="step-index">0{index + 1}</span>
                <span className="step-icon">{step.icon}</span>
                <strong>{step.title}</strong>
                <small>{step.label}</small>
              </button>
            ))}
          </div>

          <div
            key={active}
            className="method-detail"
          >
            <div className="method-detail-icon">{methodSteps[active].icon}</div>
            <span>当前节点</span>
            <h3>{methodSteps[active].title}</h3>
            <p>{methodSteps[active].body}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

function formatTime(value: number) {
  if (!Number.isFinite(value)) return "0:00";
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function DemoPlayer() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      await video.play();
      setPlaying(true);
    } else {
      video.pause();
      setPlaying(false);
    }
  };

  const seek = (value: string) => {
    const video = videoRef.current;
    if (!video || !duration) return;
    const next = Number(value);
    video.currentTime = (next / 100) * duration;
    setProgress(next);
  };

  const openFullscreen = () => {
    const wrapper = videoRef.current?.parentElement;
    if (wrapper?.requestFullscreen) {
      void wrapper.requestFullscreen();
    }
  };

  return (
    <div className="demo-player">
      <video
        ref={videoRef}
        src="/demo.mp4"
        preload="auto"
        playsInline
        onClick={togglePlay}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          if (video.duration) setProgress((video.currentTime / video.duration) * 100);
        }}
      />

      {!playing && (
        <button type="button" className="player-poster" onClick={togglePlay} aria-label="播放 FlowMind 操作视频">
          <span className="poster-play">
            <Play size={32} weight="fill" />
          </span>
          <span className="poster-copy">
            <strong>FlowMind 操作视频</strong>
            <small>法律 IP 工作流实录</small>
          </span>
        </button>
      )}

      <div className="player-controls">
        <button type="button" onClick={togglePlay} aria-label={playing ? "暂停视频" : "播放视频"}>
          {playing ? <Pause size={18} weight="fill" /> : <Play size={18} weight="fill" />}
        </button>
        <input
          type="range"
          min="0"
          max="100"
          value={progress}
          onChange={(event) => seek(event.currentTarget.value)}
          aria-label="视频播放进度"
        />
        <span>
          {duration ? `${formatTime(((progress || 0) / 100) * duration)} / ${formatTime(duration)}` : "准备播放"}
        </span>
        <button type="button" onClick={openFullscreen} aria-label="全屏播放">
          <ArrowsOutSimple size={18} weight="bold" />
        </button>
      </div>
    </div>
  );
}

function Demo() {
  const [active, setActive] = useState(0);
  const current = demoScenarios[active];

  return (
    <section id="demo" className="section demo-section">
      <div className="container">
        <Reveal>
          <div className="section-heading narrow">
            <div className="section-kicker">
              <Buildings size={16} weight="duotone" />
              第一站：法律 IP 工作流
            </div>
            <h2>先用真实流程建立可信度。</h2>
            <p>
              这里展示的是 FlowMind 已落地的第一类工作流。它证明底座能处理长文档、专业术语、多角色审查和用户偏好继承。
            </p>
          </div>
        </Reveal>

        <div className="demo-grid">
          <Reveal className="scenario-panel">
            <div className="scenario-tabs" role="tablist" aria-label="法律 IP 工作流场景">
              {demoScenarios.map((scenario, index) => (
                <button
                  key={scenario.title}
                  type="button"
                  className={active === index ? "is-active" : ""}
                  onClick={() => setActive(index)}
                  role="tab"
                  aria-selected={active === index}
                >
                  {scenario.icon}
                  <span>{scenario.title}</span>
                </button>
              ))}
            </div>

            <div
              key={current.title}
              className="scenario-card"
            >
              <div>
                <span>以前</span>
                <p>{current.before}</p>
              </div>
              <CaretRight size={20} weight="bold" />
              <div>
                <span>现在</span>
                <p>{current.after}</p>
              </div>
            </div>

            <p className="scenario-note">同样的底座，正在进入财税等更多领域。</p>
          </Reveal>

          <Reveal delay={100}>
            <DemoPlayer />
          </Reveal>
        </div>
      </div>
    </section>
  );
}

function Trust() {
  return (
    <section id="trust" className="section trust-section">
      <div className="container">
        <Reveal>
          <div className="section-heading narrow">
            <div className="section-kicker">
              <Shield size={16} weight="duotone" />
              企业信任
            </div>
            <h2>采购关心的事，要能被验证。</h2>
            <p>安全不是一句口号，而是部署、数据、审查和日志都能落到具体规则里。</p>
          </div>
        </Reveal>

        <div className="trust-grid">
          {trustItems.map((item, index) => (
            <Reveal key={item.title} delay={index * 70}>
              <article className="trust-card">
                <span>{item.icon}</span>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

function Contact() {
  return (
    <section id="contact" className="section contact-section">
      <div className="container contact-panel">
        <Reveal>
          <div className="section-kicker">
            <GitBranch size={16} weight="duotone" />
            进入工作流
          </div>
          <h2>把你行业里还靠人工搬运 AI 的流程，交给 FlowMind 重构。</h2>
          <p>已有账号可以直接登录进入系统。想沟通新行业场景，也可以通过邮件联系团队。</p>
          <div className="contact-actions">
            <a href={appLoginUrl} className="button-primary">
              <span>登录使用</span>
              <span className="button-icon">
                <SignIn size={17} weight="bold" />
              </span>
            </a>
            <a href="mailto:hello@flowmind.app" className="button-secondary light">
              <Envelope size={17} />
              联系团队
            </a>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="container footer-grid">
        <a href={appLoginUrl} className="footer-brand">
          <span className="brand-mark">FM</span>
          <span>FlowMind</span>
        </a>
        <nav aria-label="页脚导航">
          {navLinks.map(({ href, label }) => (
            <a key={href} href={href}>
              {label}
            </a>
          ))}
        </nav>
        <a href="mailto:hello@flowmind.app">hello@flowmind.app</a>
      </div>
    </footer>
  );
}

export default function LandingPage() {
  return (
    <>
      <Nav />
      <main>
        <Hero />
        <About />
        <Method />
        <Demo />
        <Trust />
        <Contact />
      </main>
      <Footer />
    </>
  );
}
