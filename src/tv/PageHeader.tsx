interface PageHeaderProps {
  title: string;
  onHome(): void;
}

export function PageHeader(props: PageHeaderProps) {
  return (
    <header aria-label="页面位置" className="page-header" role="banner">
      <div className="page-header-copy">
        <h1>{props.title}</h1>
      </div>
      <button className="ghost-button page-header-home" type="button" onClick={props.onHome}>
        回首页
      </button>
    </header>
  );
}
